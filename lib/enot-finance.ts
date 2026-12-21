import type { createAdminClient } from "./supabase/admin";
type Db = ReturnType<typeof createAdminClient>;
export type MoneyRate = { master_code:string; valid_from:string; unit_cost_rub:number };
export type LocalRate = { master_code:string|null; valid_from:string; cost_cents:number|null; mayak_cents:number|null; version:number; article?:string };

export async function enotPrices(db:Db, table:"ozon_finance_costs"|"ozon_finance_mayak", until?:string) {
  const data: MoneyRate[]=[];
  for(let start=0;;start+=1000){
    let q=db.from(table).select("master_code,valid_from,unit_cost_rub");
    if(until) q=q.lte("valid_from",until);
    const result=await q.order("valid_from").order("master_code").range(start,start+999);
    if(result.error) throw result.error;
    data.push(...result.data);
    if(result.data.length<1000) return {data,error:null};
  }
}

export async function enotLinks(db:Db,market:"wb"|"ym"|"ozon") {
  const links: {item:string;article:string;master_code:string;hidden:boolean}[]=[];
  for(let start=0;;start+=1000){
    const result=await db.from("enot_finance_links").select("item,article,master_code,hidden")
      .eq("market",market).not("master_code","is",null).order("item").range(start,start+999);
    if(result.error) throw result.error;
    links.push(...result.data);
    if(result.data.length<1000) return links;
  }
}

// Build a single, dated record per ENOT. Independent timelines prevent a
// change in freight from resetting COGS. Retain the native editor's version.
export function mergeEnotPrices(local:LocalRate[],costs:MoneyRate[],freight:MoneyRate[]) {
  type Change={local?:LocalRate;cost?:number;freight?:number};
  const timelines=new Map<string,Map<string,Change>>();
  function at(code:string,day:string){
    let days=timelines.get(code);
    if(!days) timelines.set(code,days=new Map());
    let event=days.get(day);
    if(!event) days.set(day,event={});
    return event;
  }
  for(const row of local) if(row.master_code) at(row.master_code,row.valid_from).local=row;
  for(const row of costs) at(row.master_code,row.valid_from).cost=Math.round(Number(row.unit_cost_rub)*100);
  for(const row of freight) at(row.master_code,row.valid_from).freight=Math.round(Number(row.unit_cost_rub)*100);
  const rates:LocalRate[]=local.filter(r=>!r.master_code);
  for(const [master_code,days] of timelines){
    let cost:number|null=null,mayak:number|null=null;
    for(const valid_from of [...days.keys()].sort()){
      const event=days.get(valid_from)!;
      cost=event.cost??event.local?.cost_cents??cost;
      mayak=event.freight??event.local?.mayak_cents??mayak;
      rates.push({master_code,valid_from,cost_cents:cost,mayak_cents:mayak,version:event.local?.version??0});
    }
  }
  return rates;
}
