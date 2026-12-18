import { createHash } from "node:crypto";
import type { createAdminClient } from "../supabase/admin";
import { promotionAllocation } from "./invoice-allocation";

type Db=ReturnType<typeof createAdminClient>;
type Period={
  date_from:string;date_to:string;booked_cents:number;common_cents:number;
  direct_cents:Record<string,number>;
};
const toCents=(parts:Map<string,number>)=>Object.fromEntries(
  [...parts].sort(([a],[b])=>Number(a)-Number(b)).map(([nm,amount])=>[nm,Math.round(amount*100)])
);
export function invoiceVersion(from:string,to:string,booked:number,common:number,direct:Map<string,number>,
  allocation:ReturnType<typeof promotionAllocation>) {
  const record={
    date_from:from,date_to:to,state:allocation.state,
    booked_cents:Math.round(booked*100),common_cents:Math.round(common*100),
    split_cents:toCents(allocation.split),direct_cents:toCents(direct),
  };
  const sum=(parts:Record<string,number>)=>Object.values(parts).reduce((a,b)=>a+b,0);
  if(record.common_cents+sum(record.direct_cents)!==record.booked_cents ||
    (record.state!=="pending"&&sum(record.split_cents)!==record.common_cents))
    throw new Error("Распределение не совпало с удержаниями WB");
  return {...record,digest:createHash("sha256").update(JSON.stringify(record)).digest("hex")};
}

export async function reconcileInvoices(db:Db,from:string,to:string) {
  const {data,error}=await db.rpc("wb_invoice_rechecks",{p_from:from,p_to:to});
  if(error)throw error;
  const rows=(data??[]) as (Period & {items:{nm_id:number;spend:number}[]})[];
  if(!rows.length)return;
  const versions=rows.map(row=>{
    const direct=new Map(Object.entries(row.direct_cents).map(([id,cents])=>[id,cents/100]));
    const common=row.common_cents/100;
    const allocation=promotionAllocation(common,row.items,direct,true,true);
    return invoiceVersion(row.date_from,row.date_to,row.booked_cents/100,common,direct,allocation);
  });
  const result=await db.from("wb_invoice_allocations").upsert(versions,{onConflict:"digest",ignoreDuplicates:true});
  if(result.error)throw result.error;
}
