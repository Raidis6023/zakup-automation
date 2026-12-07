import { reserveSellerSlot,noteSellerLimit,observeSellerQuota,OzonRateLimited } from "@/lib/server/ozon-seller-limits";
import { getOzonCredentials } from "../../../../lib/integrations/secrets";
import { NextRequest,NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/admin";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=180;
type PostingProduct={sku?:number|string;quantity?:number;price?:number|string|{amount?:string}};
type Posting={posting_number?:string;status?:string;products?:PostingProduct[]};
type Reply={postings?:Posting[];cursor?:string;has_next?:boolean};
const reply=(value:object,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
function priceOf(v:PostingProduct["price"]):number|null {
 const val=typeof v==="object" && v!==null?v.amount:v;
 if(val===undefined||val===null)return null;
 const n=Number(val);
 return Number.isFinite(n)&&n>=0?n:null;
}
export async function GET(request:NextRequest) {
 const secret=process.env.CRON_SECRET;
 if(!secret || request.headers.get("authorization")!=="Bearer "+secret)
   return reply({ok:false,error:"Unauthorized"},401);
 const {sellerClientId:sellerId,sellerApiKey:key}=await getOzonCredentials();
 if(!sellerId||!key)return reply({ok:false,error:"Seller API credentials missing"},503);
 const db=createAdminClient();
 const {data:active,error:activeError}=await db.from("ozon_finance_transit_current")
  .select("run_id,published_at").eq("account_key","main").maybeSingle();
 if(activeError)return reply({ok:false,error:activeError.message},503);
 if(active && Date.now()-Date.parse(active.published_at)<2*3600000)
   return reply({ok:true,status:"fresh",as_of:active.published_at});
 let {data:run,error:runError}=await db.from("ozon_finance_transit_runs")
  .select("run_id,status,cursor,pages,started_at,updated_at,last_error")
  .in("status",["running","failed"]).order("started_at",{ascending:false}).limit(1).maybeSingle();
 if(runError)return reply({ok:false,error:runError.message},503);
 if(!run) {
   const r=await db.from("ozon_finance_transit_runs")
     .insert({status:"running"}).select("run_id,status,cursor,pages,started_at,updated_at,last_error").single();
   if(r.error||!r.data)return reply({ok:false,error:r.error?.message||"Cannot create run"},503);
   run=r.data;
 }
 const runId=run.run_id;
 // Keep the search bounds fixed throughout cursor pagination, including retries.
 const anchor=Date.parse(run.started_at);
 const moscowDay=(ms:number)=>new Date(ms+3*3600000).toISOString().slice(0,10);
 const since=moscowDay(anchor-30*86400000)+"T00:00:00+03:00";
 const to=moscowDay(anchor)+"T23:59:59+03:00";
 const prefix="PANDA_TRANSIT_V1:";
 let checkpoint={since,to,rows:0,final:false};
 if(run.last_error?.startsWith(prefix)){
   try{const x=JSON.parse(run.last_error.slice(prefix.length));if(x.since!==since||x.to!==to||!Number.isSafeInteger(x.rows)||x.rows<0||typeof x.final!=="boolean")throw new Error("invalid");checkpoint=x;}
   catch{return reply({ok:false,error:"Transit checkpoint invalid"},502);}
 }
 const started=Date.now();
 let pages=0,complete=checkpoint.final,total=0,cursor=run.cursor??"",cumulative=Number(run.pages??0);
 try {
  while(!complete && pages<40 && Date.now()-started<95000) {
   await reserveSellerSlot("/v3/posting/fbo/list");
   const resp=await fetch("https://api-seller.ozon.ru/v3/posting/fbo/list",{
     method:"POST",cache:"no-store",
     headers:{"Client-Id":sellerId,"Api-Key":key,"Content-Type":"application/json"},
     body:JSON.stringify({cursor,
       filter:{since,to},
       limit:100,sort_dir:"asc",translit:false,
       with:{analytics_data:false,financial_data:true,legal_info:false}}),
     signal:AbortSignal.timeout(22000)
   });
   if(resp.status===429)throw noteSellerLimit("/v3/posting/fbo/list",resp);
   if(!resp.ok) {
     const body=(await resp.text()).slice(0,360);
     throw new Error("FBO postings HTTP "+resp.status+": "+body);
   }
   observeSellerQuota("/v3/posting/fbo/list",resp);
   const response=await resp.json() as Reply;
   if(!Array.isArray(response.postings)||typeof response.has_next!=="boolean")
     throw new Error("Ozon FBO postings: unexpected schema");
   const saved:Array<{run_id:string;posting_number:string;sku:string;posting_status:string;
     quantity:number;unit_price_rub:number|null}>=[];
   for(const posting of response.postings) {
    // Match the known-working Ozon FBO list request, then filter locally;
    // the extra API-side status filter caused HTTP 400 in Production.
    if(!["awaiting_packaging","awaiting_deliver","delivering"].includes(posting.status??""))
      continue;
    if(!posting.posting_number)continue;
    const within=new Map<string,{quantity:number;unit_price_rub:number|null}>();
    for(const p of posting.products??[]){
      const sku=String(p.sku??"");
      const quantity=Number(p.quantity??0);
      if(!sku||!Number.isSafeInteger(quantity)||quantity<0)continue;
      const price=priceOf(p.price);
      const prev=within.get(sku);
      if(!prev) within.set(sku,{quantity,unit_price_rub:price});
      else if(prev.unit_price_rub===price)prev.quantity+=quantity;
      else {prev.quantity+=quantity;prev.unit_price_rub=null;}
    }
    for(const [sku,item] of within)
      saved.push({run_id:runId,posting_number:posting.posting_number,
        sku,posting_status:posting.status??"unknown",
        quantity:item.quantity,unit_price_rub:item.unit_price_rub});
   }
   for(let i=0;i<saved.length;i+=200){
     const put=await db.from("ozon_finance_transit_entries")
       .upsert(saved.slice(i,i+200),{onConflict:"run_id,posting_number,sku"});
     if(put.error)throw new Error("Transit save: "+put.error.message);
   }
   total+=saved.length;pages++;
   const next=String(response.cursor??"");
   if(response.has_next && (!next || next===cursor))
     throw new Error("FBO postings cursor has not advanced");
   const nextCheckpoint={...checkpoint,rows:checkpoint.rows+saved.length,final:!response.has_next};
   const update=await db.from("ozon_finance_transit_runs").update({
      status:"running",cursor:next,pages:cumulative+1,updated_at:new Date().toISOString(),
      last_error:prefix+JSON.stringify(nextCheckpoint)
   }).eq("run_id",runId);
   if(update.error)throw update.error;
   cursor=next;cumulative++;checkpoint=nextCheckpoint;
   if(!response.has_next){complete=true;break}
  }
  if(complete){
    const publish=await db.from("ozon_finance_transit_current").upsert({
      account_key:"main",run_id:runId,published_at:new Date().toISOString()
    },{onConflict:"account_key"});
    if(publish.error)throw publish.error;
    const finish=await db.from("ozon_finance_transit_runs").update({status:"complete",completed_at:new Date().toISOString(),last_error:null,updated_at:new Date().toISOString()}).eq("run_id",runId);
    if(finish.error)throw finish.error;
  }
  return reply({ok:true,status:complete?"complete":"running",pages_processed:pages,pages:cumulative,processed:checkpoint.rows,
    rows_processed:total,run_id:runId});
 }catch(error) {
   const errorMessage=error instanceof Error?error.message:"Unexpected error";
   await db.from("ozon_finance_transit_runs").update({
     status:"failed",last_error:prefix+JSON.stringify({...checkpoint,error:errorMessage.slice(0,250)}),updated_at:new Date().toISOString()
   }).eq("run_id",runId);
   if(request.headers.get("X-Panda-Scheduler-Attempt")&&error instanceof OzonRateLimited)
    return reply({ok:false,status:"waiting",diagnostic_code:"RATE_LIMIT",provider_path:error.path,provider_http_status:error.actual?429:null,retryAt:error.retryAt,pages:cumulative,processed:checkpoint.rows,error:errorMessage.slice(0,250)},429);
   return reply({ok:false,status:"failed",error:errorMessage.slice(0,250)},502);
 }
}
