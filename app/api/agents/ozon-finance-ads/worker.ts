import {nextBatch} from "../../../../lib/ozon/queue-priority";
import {getPerformanceToken,PerformanceTokenFailure} from "@/lib/server/ozon-performance-token";
import {reportRetry,nextReportRetry,reportState,jobWait,readJobWait,reusableStatisticsReport,liveReportPolling} from "@/lib/ozon/report-retry.mjs";
import { getOzonCredentials } from "../../../../lib/integrations/secrets";
import { NextRequest, NextResponse } from "next/server";
import {orderSpend,dailyMoneySelection,parseCampaignCSV,campaignHeaders,productCampaignReportIds,type CampaignLine} from "../../../../lib/ozon/campaign-metrics";
import { inflateRawSync } from "node:zlib";
import { createAdminClient } from "../../../../lib/supabase/admin";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

type Job={rediscover?:boolean;id:number;date_from:string;date_to:string;status:string;last_error:string|null};
type Task={id:number;job_id:number;campaign_id:string;day:string;date_to:string;
 status:string;report_uuid:string|null;last_error:string|null;updated_at?:string};
type Db=ReturnType<typeof createAdminClient>;
type Parsed=CampaignLine;
const BASE="https://api-performance.ozon.ru";
const json=(body:object,status=200)=>NextResponse.json(body,{status,
 headers:{"Cache-Control":"no-store"}});
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
const following=(day:string)=>new Date(Date.parse(day+"T00:00:00Z")+86400000).toISOString().slice(0,10);
/** Do not silently assign a month of costs to one arbitrary date. */
export function parseHistoricCSV(text:string,from:string,to:string):Parsed[] {return parseCampaignCSV(text,from,to,true);}
/** Ozon returns a ZIP with one campaignId.csv per campaign when
 * requesting 2-10 campaigns. Decode central directory, verify CRC and
 * require all expected CSVs before marking any campaign complete.
 * Never extract ZIP filenames to disk or trust paths from the archive. */
export function reportCsvFiles(binary:Buffer,expectedCampaigns:string[],allowMissing=false):Map<string,string>{
function decodeReport(data:Buffer){

 if(data[0]===255&&data[1]===254)return data.toString("utf16le");
 try{return new TextDecoder("utf-8",{fatal:true}).decode(data);}
 catch{return new TextDecoder("windows-1251").decode(data);}
}
 if(expectedCampaigns.length<1||expectedCampaigns.length>10)
   throw new Error("Invalid Ozon campaign batch size");
 if(expectedCampaigns.length===1 && binary.subarray(0,2).toString("utf8")!=="PK")
   return new Map([[expectedCampaigns[0],decodeReport(binary)]]);
 if(binary.length<22||binary.readUInt32LE(0)!==0x04034b50)
   throw new Error("Ozon returned no ZIP for multiple campaigns");
 let end=-1;
 for(let i=binary.length-22;i>=Math.max(0,binary.length-65557);i--){
   if(binary.readUInt32LE(i)===0x06054b50){end=i;break}
 }
 if(end<0)throw new Error("ZIP end-of-directory not found");
 const total=binary.readUInt16LE(end+10),centralSize=binary.readUInt32LE(end+12);
 const centralOffset=binary.readUInt32LE(end+16);
 if((!allowMissing&&total<expectedCampaigns.length)||total>20 ||
   centralOffset+centralSize>binary.length)throw new Error("Invalid ZIP central directory");
 const expected=new Set(expectedCampaigns),out=new Map<string,string>(),seenFilenames:string[]=[];
 let p=centralOffset,totalBytes=0;
 const crcTable=new Uint32Array(256);
 for(let i=0;i<256;i++){
   let x=i;for(let j=0;j<8;j++)x=(x&1)?(0xedb88320^(x>>>1)):(x>>>1);
   crcTable[i]=x>>>0;
 }
 const crc32=(bytes:Buffer)=>{
   let crc=0xffffffff;
   for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);
   return (crc^0xffffffff)>>>0;
 };
 for(let i=0;i<total;i++){
   if(p+46>binary.length||binary.readUInt32LE(p)!==0x02014b50)
     throw new Error("Invalid ZIP file directory entry");
   const flags=binary.readUInt16LE(p+8),method=binary.readUInt16LE(p+10);
   const checksum=binary.readUInt32LE(p+16),compressed=binary.readUInt32LE(p+20);
   const uncompressed=binary.readUInt32LE(p+24),nameLength=binary.readUInt16LE(p+28);
   const extra=binary.readUInt16LE(p+30),comment=binary.readUInt16LE(p+32);
   const localOffset=binary.readUInt32LE(p+42);
   if(p+46+nameLength+extra+comment>binary.length)
     throw new Error("Truncated ZIP directory entry");
   const filename=binary.subarray(p+46,p+46+nameLength).toString("utf8");
   seenFilenames.push(filename.slice(0,100));
   p+=46+nameLength+extra+comment;
   const campaignId=expected.has("CPO_SELECTED")&&total===1&&/\.csv$/i.test(filename)?"CPO_SELECTED":filename.match(/(?:^|\/)(\d{4,20})(?:_\d{2}\.\d{2}\.\d{4}-\d{2}\.\d{2}\.\d{4})?\.csv$/i)?.[1];
   if(!campaignId||!expected.has(campaignId))continue;
   if(out.has(campaignId))throw new Error("Duplicate campaign in ZIP: "+campaignId);
   if(flags&1||![0,8].includes(method)||compressed>20*1024*1024||
      uncompressed>25*1024*1024||totalBytes+uncompressed>80*1024*1024)
      throw new Error("Unsafe or oversized ZIP campaign report");
   if(localOffset+30>binary.length||binary.readUInt32LE(localOffset)!==0x04034b50)
      throw new Error("Invalid local ZIP file header");
   const start=localOffset+30+binary.readUInt16LE(localOffset+26)+
     binary.readUInt16LE(localOffset+28);
   if(start+compressed>binary.length)throw new Error("Truncated ZIP CSV");
   const compressedData=binary.subarray(start,start+compressed);
   const data=method===8?inflateRawSync(compressedData):compressedData;
   if(data.length!==uncompressed||crc32(data)!==checksum)
      throw new Error("ZIP CRC or uncompressed length mismatch for "+campaignId);
   totalBytes+=data.length;out.set(campaignId,decodeReport(data));
 }
 if(out.size!==expectedCampaigns.length&&!allowMissing)
   throw new Error("ZIP_MISSING: "+(expectedCampaigns.length-out.size)+
     " missing; ZIP entries: "+seenFilenames.slice(0,8).join(", "));
 if(allowMissing&&!out.size)throw new Error(
   "ZIP_MISSING: no campaign CSV; ZIP entries: "+seenFilenames.slice(0,8).join(", "));
 return out;
}
class PerformanceLimit extends Error {
 readonly path:string;
 readonly retryAt:number;
 constructor(path:string,response:Response){
  const safePath=path.split("?")[0].replace(/^\/api\/client\/statistics\/[0-9a-f-]{20,}$/i,"/api/client/statistics/{UUID}");
  super("Performance "+safePath+" HTTP 429");
  this.path=safePath;
  const raw=response.headers.get("retry-after")??response.headers.get("x-ratelimit-retry");
  const now=Date.now();
  const delay=raw&&/^\d+(?:\.\d+)?$/.test(raw)?Number(raw)*1000:raw?Date.parse(raw)-now:NaN;
  this.retryAt=now+(Number.isFinite(delay)&&delay>=0&&delay<=7*86400000?Math.max(2000,delay+2000):safePath==="/api/client/statistics"?3600000:900000);
 }
}
async function token():Promise<string>{
 const {performanceClientId:id,performanceClientSecret:secret}=await getOzonCredentials();
 if(!id||!secret)throw new Error("Performance OAuth credentials missing");
 return getPerformanceToken(id,secret);
}
async function api(tokenValue:string,path:string,init?:RequestInit):Promise<Response>{
 const r=await fetch(BASE+path,{...init,cache:"no-store",
  headers:{Authorization:"Bearer "+tokenValue,Accept:"application/json",...(init?.headers??{})},
  signal:AbortSignal.timeout(26000)});
 if(r.status===429)throw new PerformanceLimit(path,r);
 if(!r.ok){
  const body=(await r.text()).slice(0,200);
  throw Object.assign(new Error("Performance "+path.split("?")[0]+" HTTP "+r.status+": "+body),{providerStatus:r.status});
 }
 return r;
}
function campaignIds(input:unknown):string[]{
 const ids=new Set<string>();
 function inspect(v:unknown,depth:number){
   if(depth>5||!v)return;
   if(Array.isArray(v)){for(const x of v.slice(0,10000))inspect(x,depth+1);return}
   if(typeof v!=="object")return;
   const o=v as Record<string,unknown>;
   // expense/json can identify a campaign with id + moneySpent rather
   // than the fields used by GET /campaign. Never discard those IDs.
   const raw=o.campaignId??o.campaign_id??o.campaignID??
     (o.sku!==undefined||o.productId!==undefined||o.offerId!==undefined?undefined:
      o.title!==undefined||o.name!==undefined||o.expense!==undefined||
      o.moneySpent!==undefined||o.money_spent!==undefined||
      o.date!==undefined?o.id:undefined);
   if((typeof raw==="number"||typeof raw==="string")&&/^\d{4,20}$/.test(String(raw)))
      ids.add(String(raw));
   for(const key of ["report","rows","list","data","items","campaigns","result","statistics","expenses","daily"]){
     if(o[key]!==undefined)inspect(o[key],depth+1);
   }
 }
 inspect(input,0);
 return [...ids];
}
// A single UUID covers at most ten campaigns. A larger ambiguous product
// list is not a substitute for a missing daily expense report.
function needsExpenseRetry(count:number,trace:Record<string,string|number>){
 return count>10 && (Number(trace.product_unknown)>0 || Number(trace.product_zero)===Number(trace.product_total));
}
async function discoverCampaigns(auth:string,job:Job,scheduled=false,trace:Record<string,string|number>={}):Promise<string[]>{
 if(scheduled&&job.date_from===job.date_to){
  try{
   const result=await dailyMoneySelection(job.date_from,path=>api(auth,path),trace);
   return result?.ids??[];
  }catch(error){
   if(error instanceof PerformanceLimit)throw error;
   return [];
  }
 }
 let fromExpense:string[]=[];
 // This lightweight, synchronous method does NOT request an async slot and
 // returns a daily campaign expense ledger. It is the primary discovery path.
 try {
  const endpoint="/api/client/statistics/expense/json?dateFrom="+
   encodeURIComponent(job.date_from)+"&dateTo="+encodeURIComponent(job.date_to);
  const r=await api(auth,endpoint);
  const ledger=await r.json();
  fromExpense=campaignIds(ledger);
  trace.expense=fromExpense.length;
  if(fromExpense.length)trace.source="expense";
 }catch(error){
  if(scheduled&&error instanceof PerformanceLimit)throw error;
  console.warn("Ozon advertising expense discovery unavailable:",message(error).slice(0,180));
 }
 if(fromExpense.length)return fromExpense;
 if(scheduled){
  // The expense report may be empty or unavailable even though today's
  // CPC data exists. The product campaign report is the documented
  // aggregate CPC method and does not consume report-generation quota.
  // Keep the older discovery path only as a last resort.
  const query="?dateFrom="+encodeURIComponent(job.date_from)+"&dateTo="+encodeURIComponent(job.date_to);
  for(const endpoint of ["/api/client/statistics/campaign/product/json","/api/client/statistics/campaign/product"]){
   try{
    const response=await api(auth,endpoint+query);
    const fromProduct=productCampaignReportIds(await response.text(),job.date_from===job.date_to?job.date_from:undefined,trace);
    trace.product=trace.product_total??fromProduct.length;
    if(fromProduct.length){
     trace.source="product";
     return fromProduct;
    }
   }catch(error){
    if(error instanceof PerformanceLimit)throw error;
    console.warn("Ozon product campaign discovery unavailable:",message(error).slice(0,180));
   }
  }
 }
 trace.source="catalog";
 const ids=new Set<string>();
 let scanned=0;
 for(let page=1;page<=30;page++){
  const path="/api/client/campaign?page="+page+"&pageSize=100";
  const response=await api(auth,path);
  const data=await response.json() as {list?:unknown;campaigns?:unknown};
  const list=Array.isArray(data.list)?data.list:
    Array.isArray(data.campaigns)?data.campaigns:undefined;
  if(!list)throw new Error("Campaign list structure is unknown, cannot mark coverage complete");
  scanned+=list.length;
  for(const raw of list){
    if(!raw||typeof raw!=="object")continue;
    const c=raw as Record<string,unknown>;
    const id=c.id;
    if(!/^\d{4,20}$/.test(String(id??"")))continue;
    // Compare calendar dates. Keep ambiguous and paused campaigns, which
    // may still carry attributed sales. A later creation is conclusive.
    const calendar=(v:unknown)=>typeof v==="string"&&/^\d{4}-\d\d-\d\d(?:T|$)/.test(v)&&Number.isFinite(Date.parse(v))?v.slice(0,10):null;
    const start=calendar(c.fromDate);
    if(start&&start>job.date_to)continue;
    if(typeof c.createdAt==="string"&&calendar(c.createdAt)&&Date.parse(c.createdAt)>=Date.parse(following(job.date_to)+"T00:00:00+03:00"))continue;
    const end=calendar(c.toDate);
    if(end&&end<job.date_from)continue;
    const type=String(c.advObjectType??"");
    if(/MEDIA|BANNER|VIDEO/.test(type))continue;
    ids.add(String(id));
  }
  const meta=data as Record<string,unknown>;
  if(list.length<100&&(meta.hasNext||meta.hasMore||meta.nextPageToken||Number(meta.totalCount??meta.total_count)>scanned)){
   if(!list.length||meta.nextPageToken)throw Error("Incomplete Ozon campaign catalog");
   continue;
  }
  if(list.length<100){trace.scanned=scanned;trace.selected=ids.size;return [...ids];}
 }
 throw new Error("Campaign list has more than 3000 entries; incomplete");
}
// Manual admin check. No queue writes, report generation or task changes.
async function expenseFingerprint(day:string,ids:string[]){
 const bytes=new TextEncoder().encode(JSON.stringify([day,[...ids].sort()]));
 const hash=await crypto.subtle.digest("SHA-256",bytes);
 return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
}

export async function previewOzonSelection(day:string){
 const auth=await token();
 const trace:Record<string,string|number>={};
 const query="?dateFrom="+encodeURIComponent(day)+"&dateTo="+encodeURIComponent(day);
 let expense:number|null=null,fingerprint:string|null=null;
 try{
  const ids=campaignIds(await (await api(auth,"/api/client/statistics/expense/json"+query)).json());
  expense=ids.length;
  if(expense)fingerprint=await expenseFingerprint(day,ids);
 }catch(error){if(error instanceof PerformanceLimit)throw error;}
 for(const suffix of ["/json",""]){
  try{
   const report=await api(auth,"/api/client/statistics/campaign/product"+suffix+query);
   const ids=productCampaignReportIds(await report.text(),day,trace);
   if(!ids.length)continue;
   const waiting=!expense&&needsExpenseRetry(ids.length,trace);
   return {day,expense,fingerprint,selected:waiting?null:expense||ids.length,total:Number(trace.product_total),
    active:Number(trace.product_active),unknown:Number(trace.product_unknown),zero:Number(trace.product_zero),
    skipped:expense||waiting?null:Number(trace.product_zero_skipped),missing:String(trace.product_missing),
    dateConflict:!!trace.product_date_conflict};
  }catch(error){if(error instanceof PerformanceLimit)throw error;}
 }
 throw Error("OZON_PRODUCT_UNAVAILABLE");
}

async function storeTasks(db:Db,job:Job,auth:string,scheduled=false){
 const trace:Record<string,string|number>={};
 const seller=await db.rpc("ozon_seller_campaigns",{p_from:job.date_from,p_to:job.date_to});
 if(seller.error)throw seller.error;
 const published=seller.data.days.length>0;
 const wanted=new Set<string>();
 for(const row of seller.data.charges){
   if(!row.valid||!row.cents||!/^\d{4,20}$/.test(row.campaign??""))continue;
   if(row.type_id==="54")wanted.add("CPO_SELECTED");
   else if(!row.items.length)wanted.add(row.campaign);
 }
 if(published)trace.source="seller_unit_number";
 // A Performance expense list mixes click and order promotions. Only
 // published Seller types can authorize a historical campaign request.
 // A CPO report always belongs to the single-day job, never a range.
 if(job.date_from!==job.date_to)wanted.delete("CPO_SELECTED");
 const campaigns=published?[...wanted]:[];
 if(published&&!campaigns.length)return 0;
 if(!campaigns.length&&!published){
  const retryAt=new Date(Date.now()+(readJobWait(job.last_error)?15:5)*60000).toISOString();
  const save=await db.from("ozon_finance_ad_sync_jobs").update({
   status:"pending",last_error:jobWait(retryAt),updated_at:new Date().toISOString()
  }).eq("id",job.id);
  if(save.error)throw save.error;
  return retryAt;
 }
 if(!campaigns.length)throw new Error("No campaigns detected: cannot publish zero advertising");
 if(campaigns.length>3000)throw new Error("Unexpected number of campaigns");
 const rows=campaigns.map(campaign_id=>({
  job_id:job.id,campaign_id,day:job.date_from,date_to:job.date_to,status:"pending"
 }));
 for(let i=0;i<rows.length;i+=200){
  const {error}=await db.from("ozon_finance_ad_campaign_tasks")
    .upsert(rows.slice(i,i+200),{onConflict:"job_id,campaign_id,day",ignoreDuplicates:true});
  if(error)throw new Error("Campaign queue: "+error.message);
  if(job.rediscover&&!published){
    const reset=await db.from("ozon_finance_ad_campaign_tasks")
     .update({status:"pending",report_uuid:null,last_error:null,metrics_ready:false,updated_at:new Date().toISOString()})
     .eq("job_id",job.id).eq("status","complete").in("campaign_id",rows.slice(i,i+200).map(x=>x.campaign_id));
    if(reset.error)throw reset.error;
  }
 }
 if(scheduled){
  try{
   const audit=await db.from("app_audit_events").insert({
    module:"system",action:"ozon_ad_discovery",result:"success",object_type:"system_route",
    object_id:"/api/agents/ozon-finance-ads",title:"Отбор рекламных кампаний Ozon",
    details:{...trace,report_from:job.date_from,report_to:job.date_to,selected:campaigns.length}
   });
   if(audit.error)console.warn("Ozon discovery audit failed",audit.error.code);
  }catch{console.warn("Ozon discovery audit unavailable");}
 }
 return campaigns.length;
}
async function markTask(db:Db,id:number,change:Record<string,unknown>){
 const {error}=await db.from("ozon_finance_ad_campaign_tasks")
  .update({...change,updated_at:new Date().toISOString()}).eq("id",id);
 if(error)throw error;
}
async function splitTask(db:Db,task:Task){
 // Some Ozon account types return an aggregate CSV without a daily column,
 // even when groupBy=DATE. In that case rerun each day, never invent dates.
 if(task.day===task.date_to)throw new Error("Single-day report has no valid SKU/date");
 const single=task.day;
 const dates:string[]=[];
 for(let date=following(single);date<=task.date_to;date=following(date))dates.push(date);
 for(let i=0;i<dates.length;i+=100){
  const {error}=await db.from("ozon_finance_ad_campaign_tasks")
    .upsert(dates.slice(i,i+100).map(day=>({
      job_id:task.job_id,campaign_id:task.campaign_id,day,date_to:day,
      status:"pending",report_uuid:null
    })),{onConflict:"job_id,campaign_id,day",ignoreDuplicates:true});
  if(error)throw error;
 }
 await markTask(db,task.id,{date_to:single,status:"pending",report_uuid:null,last_error:null});
}
async function finishedJob(db:Db,job:Job):Promise<object>{
 const {data:ledger,error:ledgerError}=await db.rpc("ozon_finance_unallocated_daily_v1",{
  p_from:job.date_from,p_to:job.date_to,p_account:"main"
 });
 if(ledgerError)throw ledgerError;
 const charged=(ledger??[]).filter((x:{type_id:string})=>x.type_id==="41")
   .reduce((sum:number,x:{amount:number|string})=>sum+Math.max(0,-Number(x.amount)),0);
 const spendByDay=new Map<string,number>();
 let spend=0;
 for(let offset=0;;offset+=1000){
  const {data:rows,error:rowsError}=await db.from("ozon_finance_ad_sku_daily").select("day,expense_rub").eq("account_key","main")
   .gte("day",job.date_from).lte("day",job.date_to).order("day").order("sku").order("campaign_id").range(offset,offset+999);
  if(rowsError)throw rowsError;
  for(const row of rows??[])spendByDay.set(row.day,(spendByDay.get(row.day)??0)+Number(row.expense_rub));
  spend+=(rows??[]).reduce((sum,x)=>sum+Number(x.expense_rub),0);
  if((rows?.length??0)<1000)break;
 }
 if(charged>0&&spend===0&&job.date_from!==job.date_to)
   throw new Error("Seller has PPC expense but Performance reported zero SKU spend");
 const proof=await db.from("ozon_seller_ad_coverage").select("day").eq("account_key","main")
  .gte("day",job.date_from).lte("day",job.date_to);
 if(proof.error)throw proof.error;
 const verified=new Set((proof.data??[]).map(r=>r.day));
 const days=[],unmatched:string[]=[];
 for(let day=job.date_from;day<=job.date_to;day=following(day)){
   if(verified.has(day))days.push({account_key:"main",day});
   else unmatched.push(day);
 }
 if(days.length){
   const {error:coverageError}=await db.from("ozon_finance_ad_coverage")
     .upsert(days,{onConflict:"account_key,day"});
   if(coverageError)throw coverageError;
 }
 const {error:updateError}=await db.from("ozon_finance_ad_sync_jobs")
  .update({status:"complete",last_error:unmatched.length?"Требуется сверка CPC за "+unmatched.join(", "):null,updated_at:new Date().toISOString()})
  .eq("id",job.id);
 if(updateError)throw updateError;
 return {phase:"complete",unmatched,days:days.length,sku_spend_rub:Math.round(spend*100)/100,
  seller_ppc_reference_rub:Math.round(charged*100)/100,
  note:"Performance is an allocation weight, Seller PPC is charged only once."};
}
export async function runHistoricalAdvertising(request:NextRequest){
 const tokenHeader=request.headers.get("authorization");
 const authorized=Boolean(tokenHeader&&(
  (process.env.CRON_SECRET&&tokenHeader==="Bearer "+process.env.CRON_SECRET)||
  (process.env.OZON_AD_CRON_SECRET&&tokenHeader==="Bearer "+process.env.OZON_AD_CRON_SECRET)));
 if(!authorized)return json({ok:false,error:"Unauthorized"},401);
 const scheduled=!!request.headers.get("X-Panda-Scheduler-Attempt");
 const db=createAdminClient(),now=new Date(),started=Date.now();
 const leaseUntil=new Date(started+180000).toISOString();
 const claim=await db.from("ozon_finance_ad_worker_control")
  .update({lease_until:leaseUntil,updated_at:now.toISOString()})
  .eq("account_key","main").lte("lease_until",now.toISOString())
  .lte("retry_after",now.toISOString()).select("account_key").maybeSingle();
 if(claim.error)return json({ok:false,error:claim.error.message},503);
 if(!claim.data){
    const {data:control}=await db.from("ozon_finance_ad_worker_control").select("last_phase,last_error,retry_after").eq("account_key","main").maybeSingle();
    if(control?.last_phase==="auth_failed")return json({ok:false,phase:"cooldown",diagnostic_code:"AUTH",provider_http_status:null,report_retry_at:control.retry_after,error:"Сохранённый отказ авторизации Performance; новый запрос не выполнялся"},502);
    const quota=control?.last_phase==="ozon_global_quota";
    const path=control?.last_error?.match(/^Performance (\/api\/client\/[a-zA-Z/{}]+) HTTP 429/)?.[1];
    return json({ok:true,phase:"lease_or_cooldown",retryAt:control?.retry_after,...(scheduled?{
      retry_scope:quota&&!control?.last_error?.startsWith("Performance /api/client/statistics HTTP 429")?"provider":"history",
      ...(quota?{diagnostic_code:"RATE_LIMIT",provider_http_status:null,provider_path:path??null}:{diagnostic_code:"BUSY",provider_http_status:null})
    }:{}),message:"Account-level Performance report is already running or rate-limited"});
  }
 let active:Task|undefined;
 let stage="select";
 let phase="starting",failure:string|null=null,delay=0;
 let reportFrom:string|undefined,reportTo:string|undefined,reportId:string|undefined;
 try{
  // A live UUID report must be polled and finalized BEFORE requesting a
  // new day. Then prioritize freshest missing dates over stale historical jobs.
  // This prevents both overlapping account reports and starvation of today.
  const inflight=await db.from("ozon_finance_ad_campaign_tasks")
    .select("job_id").eq("status","requested")
    .order("updated_at",{ascending:true}).limit(1).maybeSingle();
  if(inflight.error)throw inflight.error;
  // Always finish the already requested UUID first. Manual range selection
  // can then prioritize its own pending historical jobs without discarding
  // an older running job or generating two concurrent provider reports.
  const periodFrom=request.nextUrl.searchParams.get('from');
  const periodTo=request.nextUrl.searchParams.get('to');
  const scoped=!!periodFrom&&!!periodTo;
  const columns="id,date_from,date_to,status,last_error,rediscover";
  const queued=db.from("ozon_finance_ad_sync_jobs").select(columns)
    .eq("account_key","main").in("status",["running","pending","failed"]);
  let job:Job|null=null;
  let preferred:string[]=[];
  if(inflight.data?.job_id){
   const chosen=await db.from("ozon_finance_ad_sync_jobs").select(columns).eq("account_key","main").eq("id",inflight.data.job_id).limit(1).maybeSingle();
   if(chosen.error)throw chosen.error;
   job=chosen.data as Job|null;
   if(!job)throw Error("Requested Ozon report has no active job");
  }else{
   // Defer only jobs with no ready tasks; don't let a failed report block
   // another date. Live UUID always wins above.
   const krasnoyarskToday=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
   const lastHistorical=new Date(Date.parse(krasnoyarskToday+'T00:00:00Z')-86400000).toISOString().slice(0,10);
   const candidates=await queued.order("date_to",{ascending:false}).order("date_from",{ascending:true}).limit(1000);
   if(candidates.error)throw candidates.error;
   const all=(candidates.data??[]) as Job[];
   // A parent wait is a hint for an empty queue, not a lock on a new sibling.
   const waiting=all.filter(x=>x.date_to<=lastHistorical&&Date.parse(readJobWait(x.last_error)??"")>Date.now());
   const awake=new Set<number>();
   for(let i=0;i<waiting.length;i+=100){
    const hits=await db.from("ozon_finance_ad_campaign_tasks").select("job_id")
     .in("job_id",waiting.slice(i,i+100).map(x=>x.id)).eq("status","pending").limit(1000);
    if(hits.error)throw hits.error;
    for(const row of hits.data??[])awake.add(row.job_id);
   }
   const ready=all.filter(x=>x.date_to<=lastHistorical&&(awake.has(x.id)||!(Date.parse(readJobWait(x.last_error)??"")>Date.now())));
   job=(scoped?ready.find(x=>x.date_from>=periodFrom!&&x.date_to<=periodTo!):null)??ready[0]??null;
   const discoverFresh=job?.date_to===lastHistorical&&(job.rediscover||job.status==='pending');
   if(scheduled&&!scoped&&!discoverFresh&&ready.length){
    const ids=ready.filter(x=>x.date_from===x.date_to&&!x.rediscover).map(x=>x.id);
    if(ids.length){
     const pending=[];
     for(let offset=0;;offset+=1000){
      const page=await db.from("ozon_finance_ad_campaign_tasks").select("job_id,day,date_to,campaign_id")
       .in("job_id",ids).eq("status","pending").is("last_error",null).order("id").range(offset,offset+999);
      if(page.error)throw page.error;
      pending.push(...page.data);
      if(page.data.length<1000)break;
     }
     if(pending.length){
      const previous=await db.from("ozon_finance_ad_campaign_tasks").select("day").in("status",["complete","failed"])
       .order("updated_at",{ascending:false}).limit(1).maybeSingle();
      const bills=await db.rpc("ozon_seller_campaigns",{p_from:pending.map(t=>t.day).sort()[0],p_to:lastHistorical});
      if(bills.error)throw bills.error;
      const pick=nextBatch(ready,pending,bills.data.charges,lastHistorical,previous.data?.day);
      if(pick){job=ready.find(x=>x.id===pick.job)!;preferred=pick.ids;}
     }
    }
   }
   if(!job){
    const due=all.map(x=>Date.parse(readJobWait(x.last_error)??"")).filter(t=>t>Date.now());
    phase=due.length?"history_cooldown":"idle";
    return json({ok:true,phase,...(due.length?{retryAt:new Date(Math.min(...due,Date.now()+5*60000)).toISOString(),retry_scope:"history"}:{})});
   }
  }
  const selected=job as Job;
  reportFrom=selected.date_from;reportTo=selected.date_to;
  const covered=await db.from("ozon_seller_ad_coverage").select("day")
   .eq("account_key","main").gte("day",selected.date_from).lte("day",selected.date_to);
  if(covered.error)throw covered.error;
  const requiredDays=(Date.parse(selected.date_to)-Date.parse(selected.date_from))/86400000+1;
  const pendingMetrics=await db.from("ozon_finance_ad_campaign_tasks").select('id',{head:true,count:'exact'}).eq('job_id',selected.id).neq('status','archived').or('status.neq.complete,metrics_ready.eq.false');
  if(pendingMetrics.error)throw pendingMetrics.error;
  const taskCheck=await db.from('ozon_finance_ad_campaign_tasks').select('id',{head:true,count:'exact'}).eq('job_id',selected.id);if(taskCheck.error)throw taskCheck.error;
  // Coverage verified by a completed multi-day job also satisfies an older
  // daily job that has never requested any report. Never replay its campaigns.
  // Retain pending tasks when their own coverage remains unconfirmed.
  if(!inflight.data&&!selected.rediscover&&(covered.data?.length??0)>=requiredDays &&
    (Number(taskCheck.count)===0 || pendingMetrics.count===0)){
    await db.from("ozon_finance_ad_sync_jobs")
      .update({status:"complete",last_error:null,updated_at:new Date().toISOString()})
      .eq("id",selected.id);
    phase="already_cached";return json({ok:true,phase,period:selected.date_from+".."+selected.date_to});
  }
  const {count,error:countError}=await db.from("ozon_finance_ad_campaign_tasks")
   .select("id",{head:true,count:"exact"}).eq("job_id",selected.id);
  if(countError)throw countError;
  if(!inflight.data&&(!count||selected.rediscover)){
    const countCampaigns=await storeTasks(db,selected,await token(),scheduled);
    // Discovery only lists missing Seller weights. An empty list says nothing
    // about outstanding rechecks of existing weights. Continue with the same
    // per-task lookup and completion gate as an ordinary queue iteration.
    if(typeof countCampaigns==="string"){
      phase="history_cooldown";
      return json({ok:true,phase,retryAt:countCampaigns,retry_scope:"history",
       diagnostic_code:"REPORT_NOT_READY",provider_path:"/api/client/statistics/expense/json",
       report_from:selected.date_from,report_to:selected.date_to});
    }
    await db.from("ozon_finance_ad_sync_jobs")
      .update({status:"running",rediscover:false,last_error:null,updated_at:new Date().toISOString()})
      .eq("id",selected.id);
    if(countCampaigns>0){
      phase="campaigns_queued";
      return json({ok:true,phase,campaigns:countCampaigns,
        reports:countCampaigns,period:selected.date_from+".."+selected.date_to});
    }
  }
  // Re-read existing completed reports to backfill metrics without charging another import.
  const legacy=await db.from('ozon_finance_ad_campaign_tasks').select('id,report_uuid').eq('job_id',selected.id).eq('status','complete').eq('metrics_ready',false).limit(10);
  if(legacy.error)throw legacy.error;
  if(!preferred.length&&!inflight.data&&legacy.data?.length){for(const item of legacy.data)await markTask(db,item.id,{status:item.report_uuid?'requested':'pending',last_error:null});}
  // Only one UUID may be live for this account. Poll it before creating
  // another request, including after a Vercel function restart.
  // Failed tasks are distinct from live UUIDs; restore only their own
  // cooled-down retry, leaving good campaigns and saved SKU rows untouched.
  if(!inflight.data?.job_id){
   const failed=await db.from("ozon_finance_ad_campaign_tasks").select("id,last_error,updated_at,report_uuid").eq("job_id",selected.id).eq("status","failed").order("updated_at",{ascending:true}).limit(1000);
   if(failed.error)throw failed.error;
   const ready=(failed.data??[]).filter(x=>Date.parse(reportRetry(x.last_error)?.retryAt??new Date(Date.parse(x.updated_at)+900000).toISOString())<=Date.now());
   const resume=preferred.length?undefined:ready.find(x=>x.report_uuid)?.report_uuid;
   if(resume){
     const restored=await db.from("ozon_finance_ad_campaign_tasks").update({status:"requested"})
       .eq("job_id",selected.id).eq("status","failed").eq("report_uuid",resume);
     if(restored.error)throw restored.error;
   }else if(!preferred.length)for(const item of ready)await markTask(db,item.id,{status:"pending",report_uuid:null});
  }
  let lookup=db.from("ozon_finance_ad_campaign_tasks")
   .select("id,job_id,campaign_id,day,date_to,status,report_uuid,last_error,updated_at")
   .eq("job_id",selected.id).in("status",["requested","pending"]);
  if(preferred.length)lookup=lookup.in("campaign_id",preferred).is("last_error",null);
  const q=await lookup
   .order("status",{ascending:false})
   .order("day",{ascending:true}).order("campaign_id",{ascending:true})
   .limit(1);
  if(q.error)throw q.error;
  if(!q.data?.length){
    const failed=await db.from("ozon_finance_ad_campaign_tasks").select("id,last_error,updated_at").eq("job_id",selected.id).eq("status","failed").limit(1000);
    if(failed.error)throw failed.error;
    if(failed.data?.length){
     const due=failed.data.map(x=>Date.parse(reportRetry(x.last_error)?.retryAt??new Date(Date.parse(x.updated_at)+900000).toISOString())).filter(Number.isFinite);
     const retryAt=new Date(Math.max(Date.now()+60000,due.length?Math.min(...due):Date.now()+900000)).toISOString();
     const save=await db.from("ozon_finance_ad_sync_jobs").update({status:"failed",last_error:jobWait(retryAt),updated_at:new Date().toISOString()}).eq("id",selected.id);
     if(save.error)throw save.error;
     phase="job_deferred";
     return json({ok:true,phase,failed_reports:failed.data.length,report_retry_at:retryAt,report_from:selected.date_from,report_to:selected.date_to});
    }
    const incomplete=await db.from("ozon_finance_ad_campaign_tasks").select("id",{count:"exact",head:true}).eq("job_id",selected.id).neq("status","archived").or("status.neq.complete,metrics_ready.eq.false");
    if(incomplete.error||Number(incomplete.count)!==0)throw Error("Ozon advertising tasks are not verified");
    phase="checking_coverage";return json({ok:true,...await finishedJob(db,selected)});
  }
  const task=q.data[0] as Task;
  active=task;
  stage="token";
  reportFrom=task.day;reportTo=task.date_to;reportId=task.report_uuid??undefined;
  const access=await token();
  if(task.status==="pending"){
    // Account-level concurrency stays ONE report. Inside it Ozon supports
    // up to ten campaign CSVs packed into a single verified ZIP archive.
    // Group only identical report periods so day attribution remains valid.
    const cpo=task.campaign_id==="CPO_SELECTED";
    const forceSingle=cpo||!!task.last_error;
    let batchQuery=db.from("ozon_finance_ad_campaign_tasks")
      .select("id,job_id,campaign_id,day,date_to,status,report_uuid,last_error")
      .eq("job_id",selected.id).eq("status","pending")
      .eq("day",task.day).eq("date_to",task.date_to);
    batchQuery=forceSingle?batchQuery.eq("id",task.id):
      batchQuery.is("last_error",null);
    if(!cpo)batchQuery=batchQuery.neq("campaign_id","CPO_SELECTED");
    if(preferred.length&&!forceSingle)batchQuery=batchQuery.in("campaign_id",preferred);
    const batchResult=await batchQuery.order("campaign_id",{ascending:true})
      .limit(forceSingle?1:10);
    if(batchResult.error)throw batchResult.error;
    let batch=(batchResult.data??[]) as Task[];
    if(!preferred.length&&scheduled&&!forceSingle&&task.day===task.date_to&&batch.length===10){
      // CPC is only a priority hint. It never confirms a missing report,
      // replaces an in-flight UUID or removes pending campaigns.
      const facts=await db.from("ozon_finance_ad_sku_daily").select("campaign_id")
        .eq("account_key","main").eq("day",task.day).eq("metrics_version",2)
        .order("expense_rub",{ascending:false}).limit(1000);
      if(!facts.error&&facts.data?.length){
        const active=[...new Set(facts.data.map(row=>String(row.campaign_id)))].slice(0,50);
        const priority=await db.from("ozon_finance_ad_campaign_tasks")
          .select("id,job_id,campaign_id,day,date_to,status,report_uuid,last_error")
          .eq("job_id",selected.id).eq("status","pending").eq("day",task.day)
          .eq("date_to",task.date_to).is("last_error",null).in("campaign_id",active)
          .order("campaign_id").limit(10);
        if(!priority.error&&priority.data?.length){
          batch=[...new Map([...(priority.data as Task[]),...batch].map(row=>[row.id,row])).values()].slice(0,10);
        }
      }
    }
    if(task.campaign_id!=="CPO_SELECTED")batch=batch.filter(item=>item.campaign_id!=="CPO_SELECTED");
    if(!batch.length)throw new Error("Pending batch disappeared");
    // Previously queued numeric CPO IDs can survive a change of source.
    // Revalidate immediately before dispatch, including manual retries.
    if(!cpo){
     const scope=await db.rpc("ozon_seller_campaigns",{p_from:task.day,p_to:task.date_to});
     if(scope.error)throw scope.error;
     const allowed=new Set<string>(scope.data.charges.filter((c:{valid:boolean;type_id:string;cents:number})=>
       c.valid&&c.type_id==="41"&&c.cents).map((c:{campaign:string})=>c.campaign));
     const rejected=batch.filter(item=>!allowed.has(item.campaign_id));
     for(const item of rejected){
      const retry=nextReportRetry(item.last_error,null,"NO_SELLER_CPC");
      await markTask(db,item.id,{status:"failed",last_error:retry.value});
     }
     batch=batch.filter(item=>allowed.has(item.campaign_id));
     if(!batch.length){
      phase="report_terminal_error";
      return json({ok:true,phase,failed_reports:rejected.length,parse_reason:"NO_SELLER_CPC"});
     }
    }
    const campaigns=batch.map(x=>x.campaign_id);
    // Recover an exact recent external report before consuming another
    // generation slot. Failed single-campaign retries must not replay
    // their rejected UUID. The existing account lease stays in force.
    let reused:ReturnType<typeof reusableStatisticsReport>=null;
    const checking=scheduled&&!forceSingle?await db.from("ozon_cpc_review").select("campaign")
      .eq("day",task.day).in("campaign",campaigns).is("reviewed_at",null).limit(1):null;
    if(checking?.error)throw checking.error;
    if(scheduled&&!forceSingle&&!checking?.data?.length){
     try{
      const list=await api(access,"/api/client/statistics/externallist?page=1&pageSize=100");
      reused=reusableStatisticsReport(await list.json(),campaigns,task.day,task.date_to);
     }catch(error){
      if(error instanceof PerformanceLimit)throw error;
      // Optional list is not available on all accounts; no unknown report
      // is treated as coverage. Fall back to the original generator.
     }
    }
    let uuid:string;
    if(reused)uuid=reused.uuid;
    else{
     let created:Response;
     try{
      created=task.campaign_id==="CPO_SELECTED"?await api(access,"/api/client/statistic/orders/generate",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({from:task.day+"T00:00:00+03:00",to:task.day+"T23:59:59+03:00"})
     }):await api(access,"/api/client/statistics",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({campaigns,dateFrom:task.day,dateTo:task.date_to,groupBy:"DATE"})});
     }catch(error){
      // Only a definite rejection of this POST can be isolated without a UUID.
      // Timeouts, account limits and auth failures retain the global guard.
      if((error as {providerStatus?:number})?.providerStatus!==400)throw error;
      const split=batch.length>1;
      const retry=nextReportRetry(task.last_error,null,"CREATE_HTTP_400");
      // A bad campaign can reject the whole ZIP. Leave its members pending
      // with a marker so each is requested separately before blaming any one.
      const patch=split?{last_error:"PANDA_OZON_SPLIT_HTTP_400"}:
       {status:"failed",last_error:retry.value};
      const parked=await db.from("ozon_finance_ad_campaign_tasks")
       .update({...patch,updated_at:new Date().toISOString()})
       .eq("job_id",selected.id).eq("status","pending").is("report_uuid",null)
       .in("id",batch.map(x=>x.id)).select("id");
      if(parked.error)throw parked.error;
      if(parked.data?.length!==batch.length)throw Error("Rejected report task set changed");
      phase="report_terminal_error";
      return json({ok:true,phase,diagnostic_code:"REPORT_GENERATION_FAILED",
       provider_path:task.campaign_id==="CPO_SELECTED"?"/api/client/statistic/orders/generate":"/api/client/statistics",
       provider_http_status:400,diagnostic_step:"create",report_from:task.day,report_to:task.date_to,
       failed_reports:split?0:1,campaigns,...(split?{}:{report_retry_at:retry.retryAt})});
     }
     const raw=await created.json() as {UUID?:string;uuid?:string};
     uuid=String(raw.UUID??raw.uuid??"");
    }
    if(!/^[A-Fa-f0-9-]{36}$/.test(uuid))throw new Error("Statistics returned no report UUID");
    const updated=await db.from("ozon_finance_ad_campaign_tasks")
      .update({status:"requested",report_uuid:uuid,last_error:forceSingle?task.last_error:null,
        updated_at:new Date().toISOString()})
      .eq("job_id",selected.id).eq("status","pending")
      .in("id",batch.map(x=>x.id)).select("id");
    if(updated.error)throw updated.error;
    if(updated.data?.length!==batch.length)
      throw new Error("Batch UUID was not persisted to every campaign");
    phase="report_requested";
    const age=liveReportPolling(Date.now(),reused?.created,Date.now());
    delay=reused?.state==="OK"?60000:scheduled?age.delay:2*60*1000;
    return json({ok:true,phase,uuid,batch_size:campaigns.length,
      campaigns,period:task.day+".."+task.date_to,
      ...(scheduled?{report_id:uuid,report_from:task.day,report_to:task.date_to,
       reused_report:!!reused,report_wait_minutes:age.waitMinutes,report_requested_at:age.requestedAt,retryAt:new Date(Date.now()+delay).toISOString(),
       diagnostic_code:"REPORT_NOT_READY",provider_http_status:200,provider_path:reused?"/api/client/statistics/externallist":cpo?"/api/client/statistic/orders/generate":"/api/client/statistics"}:{})});
  }
  if(!task.report_uuid)throw new Error("Missing UUID for pending report");
  const terminalFailure=async(reason:string)=>{
   const affected=await db.from("ozon_finance_ad_campaign_tasks").select("id,last_error").eq("job_id",selected.id).eq("status","requested").eq("report_uuid",task.report_uuid);
   if(affected.error||!affected.data?.length)throw Error("Failed report has no recorded tasks");
   let latest=0;
   for(const item of affected.data){
    const retry=nextReportRetry(item.last_error,task.report_uuid,reason);
    await markTask(db,item.id,{status:"failed",report_uuid:null,last_error:retry.value});
    latest=Math.max(latest,Date.parse(retry.retryAt));
   }
   phase="report_terminal_error";
   return json({ok:true,phase,diagnostic_code:"REPORT_GENERATION_FAILED",provider_path:"/api/client/statistics/{UUID}",provider_http_status:reason==="NOT_FOUND"?404:200,report_id:task.report_uuid,parse_reason:reason,diagnostic_step:stage,failed_reports:affected.data.length,report_retry_at:new Date(latest).toISOString(),report_from:task.day,report_to:task.date_to});
  };
  stage="status";
  let ready:Response;
  try{ready=await api(access,"/api/client/statistics/"+encodeURIComponent(task.report_uuid));}
  catch(error){if(message(error).includes("HTTP 404"))return await terminalFailure("NOT_FOUND");throw error;}
  const report=await ready.json() as {state?:string;error?:string;UUID?:string;createdAt?:string};
  if(report.UUID&&report.UUID!==task.report_uuid)throw Error("Ozon returned a different report UUID");
  const state=reportState(report.state);
  if(state==="terminal_error")return await terminalFailure(String(report.state));
  if(state==="poll"){
   const age=liveReportPolling(task.updated_at,report.UUID===task.report_uuid?report.createdAt:undefined,Date.now());
   phase="report_processing";delay=scheduled?age.delay:3*60*1000;
   return json({ok:true,phase,task_id:task.id,state:report.state,report_id:task.report_uuid,retryAt:new Date(Date.now()+delay).toISOString(),
     ...(scheduled?{diagnostic_code:"REPORT_NOT_READY",provider_http_status:200,provider_path:"/api/client/statistics/{UUID}",provider_sub_status:report.state,report_from:task.day,report_to:task.date_to,
      report_wait_minutes:age.waitMinutes,report_requested_at:age.requestedAt,retry_scope:"history"}:{})});
  }
  if(state!=="ready")throw Error("Unexpected campaign report state: "+String(report.state));
  const grouped=await db.from("ozon_finance_ad_campaign_tasks")
    .select("id,job_id,campaign_id,day,date_to,status,report_uuid,last_error")
    .eq("job_id",selected.id).eq("status","requested")
    .eq("report_uuid",task.report_uuid).order("campaign_id");
  if(grouped.error)throw grouped.error;
  const batch=(grouped.data??[]) as Task[];
  if(!batch.length||batch.length>10)throw new Error("Missing or oversized UUID batch");
  if(batch.some(x=>x.day!==task.day||x.date_to!==task.date_to))
    throw new Error("Mixed date windows in campaign batch");
  stage="download";
  const csvResponse=await api(access,"/api/client/statistics/report?UUID="+
    encodeURIComponent(task.report_uuid));
  const archive=Buffer.from(await csvResponse.arrayBuffer());
  stage="archive";
  if(task.campaign_id==="CPO_SELECTED"){
    if(batch.length!==1||task.day!==task.date_to)throw Error("Invalid CPO window");
    let items:ReturnType<typeof orderSpend>;
    try{items=orderSpend(reportCsvFiles(archive,[task.campaign_id]).get(task.campaign_id)!);}
    catch(error){return await terminalFailure(message(error).includes("отсутствуют SKU")?"CPO_HEADER":message(error).includes("без SKU")?"CPO_SKU":"CPO_INVALID_CSV");}
    if(!items.length)return await terminalFailure("CPO_EMPTY");
    const billed=await db.rpc("ozon_cpo_days",{p_from:task.day,p_to:task.day});
    if(billed.error)throw billed.error;
    if(!billed.data?.length||Math.round(Number(billed.data[0].billed)*100)!==
       items.reduce((sum,r)=>sum+Math.round(r.expense*100),0))
      return await terminalFailure("CPO_TOTAL_MISMATCH");
    const saved=await db.from("ozon_cpo_snapshots").upsert({
      account_key:"main",day:task.day,report_id:task.report_uuid,items
    },{onConflict:"account_key,day,report_id",ignoreDuplicates:true});
    if(saved.error)throw saved.error;

    await markTask(db,task.id,{status:"complete",rows_saved:items.length,metrics_ready:true,last_error:null});
    phase="report_saved";
    return json({ok:true,phase,batch_size:1,sku_day_rows:items.length,report_from:task.day,report_to:task.day});
  }
  // Ozon may omit individual CSVs from an otherwise valid ZIP. Preserve
  // every verified campaign instead of discarding the whole ten-campaign
  // request. Missing files remain UNKNOWN and are retried individually.
  let files:Map<string,string>;
  try{files=reportCsvFiles(archive,batch.map(x=>x.campaign_id),batch.length>1);}
  catch(error){return await terminalFailure(message(error).includes("ZIP")?"ZIP_INVALID":"ARCHIVE_INVALID");}
  stage="csv";
  const present:Task[]=[],invalid=new Map<number,string>();
  const absent=batch.filter(x=>!files.has(x.campaign_id));
  const allLines:Array<{account_key:string;day:string;sku:string;
    campaign_id:string;expense_rub:number;control?:Parsed["control"];gross_rub?:number;adjustment_rub?:number;bonus_rub?:number;views:number|null;clicks:number|null;carts:number|null;orders:number|null;revenue_rub:number|null;metrics_version:number}>=[];
  const balanced=new Set<number>();
  for(const item of batch){
    if(!files.has(item.campaign_id))continue;
    let parsed:Parsed[];
    try{
      parsed=parseHistoricCSV(files.get(item.campaign_id)!,item.day,item.date_to);
    }catch(error){
      if(message(error).startsWith("CSV_NO_DAILY_DATE")&&item.day!==item.date_to){
        // Discard every partial result of this ZIP and create independently
        // verifiable day tasks. Never mark a batch complete on partial data.
        for(const original of batch)await splitTask(db,original);
        phase="split_into_daily_reports";
        return json({ok:true,phase,batch_size:batch.length,
          period:item.day+".."+item.date_to});
      }
      const msg=message(error);
      const reason=msg.includes("Non-SKU")?"CSV_NO_SKU":msg.includes("метрик")?"CSV_NUMBER":
        msg.includes("columns")||msg.includes("Неоднозначный")?"CSV_HEADER":
        msg.includes("correction")||msg.includes("weights")?"CSV_CORRECTION":
        msg.includes("date")?"CSV_DATE":msg.includes("total")?"CSV_TOTAL":"CSV_INVALID";
      invalid.set(item.id,reason);
      absent.push(item);
      continue;
    }
    present.push(item);
    if(parsed[0]?.balanced)balanced.add(item.id);
    allLines.push(...parsed.map(x=>({account_key:"main",day:x.day,sku:x.sku,
      campaign_id:item.campaign_id,expense_rub:x.expense,control:x.control,gross_rub:x.gross,adjustment_rub:x.adjustment,bonus_rub:x.bonus,views:x.views,clicks:x.clicks,carts:x.carts,orders:x.orders,revenue_rub:x.revenue,metrics_version:1})));
  }
  stage="save";
  if(!present.length&&invalid.size===1&&batch.length===1)return await terminalFailure(invalid.get(batch[0].id)!);
  const published=await db.rpc("ozon_publish_cpc",{p_report:task.report_uuid,
    p_reports:present.map(item=>({id:item.id,campaign:item.campaign_id,balanced:balanced.has(item.id),
      headers:campaignHeaders(files.get(item.campaign_id)!),
      rows:allLines.filter(x=>x.campaign_id===item.campaign_id)}))});
  if(published.error)throw new Error("Advertising SKU cache error: "+published.error.message);
  for(const item of absent){
    const retry=nextReportRetry(item.last_error,task.report_uuid,invalid.get(item.id)??"ZIP_MISSING");
    await markTask(db,item.id,{status:"failed",report_uuid:null,last_error:retry.value});
  }
  const {error:jobUpdateError}=await db.from("ozon_finance_ad_sync_jobs")
    .update({status:"running",last_error:null,updated_at:new Date().toISOString()})
    .eq("id",selected.id);
  if(jobUpdateError)throw jobUpdateError;
  phase=present.length?"report_saved":"report_terminal_error";
  return json({ok:true,phase,batch_size:present.length,failed_reports:invalid.size,
    held_versions:published.data,requested_campaigns:batch.length,missing_campaigns:absent.length,
    campaigns:present.map(x=>x.campaign_id),sku_day_rows:allLines.length,
    spend_rub:Math.round(allLines.reduce((sum,row)=>sum+row.expense_rub,0)*100)/100});
 }catch(error){
  failure=message(error).slice(0,350);
  const auth=/HTTP (401|403)\b/.test(failure);
  delay=auth?6*60*60*1000:/HTTP 429/.test(failure)?60*60*1000:15*60*1000;
  if(scheduled&&(error instanceof PerformanceLimit||error instanceof PerformanceTokenFailure)&&error.retryAt)delay=Math.max(2000,error.retryAt-Date.now());
  if(auth)phase="auth_failed";
  else if(/HTTP 429/.test(failure))phase="ozon_global_quota";
  else phase="sync_error";
  const http=Number(failure.match(/HTTP (\d{3})\b/)?.[1])||null;
  const dbCode=String((error as {code?:unknown})?.code??"");
  const code=/^[0-9A-Z]{5}$/.test(dbCode)?dbCode:null;
  const diagnosis="AD_"+stage.toUpperCase()+(code?"_"+code:http?"_HTTP_"+http:"");
  if(phase==="sync_error"&&active?.report_uuid&&stage!=="token"&&
     Date.parse(active.updated_at??"")<=Date.now()-3600000){
    // Retain the UUID for a status check, not a new generation. No loss on a
    // failed download or partial DB write. The account lease is still held.
    const retry=nextReportRetry(active.last_error,active.report_uuid,diagnosis);
    const parked=await db.from("ozon_finance_ad_campaign_tasks")
      .update({status:"failed",last_error:retry.value})
      .eq("job_id",active.job_id).eq("report_uuid",active.report_uuid).eq("status","requested").select("id");
    if(!parked.error&&parked.data?.length){
      phase="job_deferred";delay=60000;failure=diagnosis;
      return json({ok:true,phase,diagnostic_code:"REPORT_NOT_READY",diagnostic_step:stage,
        parse_reason:diagnosis,provider_http_status:http,db_error_code:code,
        report_id:reportId,report_from:reportFrom,report_to:reportTo,report_retry_at:retry.retryAt});
    }
  }
  console.warn("Ozon Performance finance worker",phase,diagnosis);
  // Preserve pending tasks and UUID across failures. No parallel resend.
  return json({ok:false,phase,diagnostic_step:stage,db_error_code:code,parse_reason:diagnosis,retry_minutes:delay/60000,retryAt:auth?null:new Date(Date.now()+delay).toISOString(),report_retry_at:auth?new Date(Date.now()+delay).toISOString():null,...(scheduled&&(error instanceof PerformanceLimit||error instanceof PerformanceTokenFailure&&error.status===429)?{diagnostic_code:"RATE_LIMIT",provider_path:error.path,retry_scope:error.path==="/api/client/statistics"?"history":"provider"}:auth?{diagnostic_code:"AUTH",provider_path:failure.startsWith("Performance token:")?"/api/client/token":null}:{}),provider_http_status:auth?Number(failure.match(/HTTP (401|403)\b/)?.[1]??401):phase==="ozon_global_quota"?429:http,...(scheduled?{report_from:reportFrom,report_to:reportTo,report_id:reportId}:{}),error:failure},phase==="ozon_global_quota"?429:502);
 }finally{
  await db.from("ozon_finance_ad_worker_control").update({
    lease_until:new Date().toISOString(),
    retry_after:new Date(Date.now()+delay).toISOString(),
    last_phase:phase,last_error:failure,updated_at:new Date().toISOString()
  }).eq("account_key","main").eq("lease_until",leaseUntil);
 }
}

export async function previewDailyMoney(day:string){
 const auth=await token(),trace:Record<string,string|number>={};
 const report=await dailyMoneySelection(day,path=>api(auth,path),trace,true);
 return {day,provisional:report?.provisional,selected:report?.ids.length??null,paid:trace.expense??null,extra:report?report.ids.length-report.paid.length:null,
  expenseRows:trace.expense_rows,productRows:trace.product_rows??null,unknown:Number(trace.expense_unknown||trace.product_unresolved||0)};
}

// Rebuild only untouched work. Never replace a requested UUID, completed
// report, previous error or a campaign with persisted SKU evidence.
function checkExpenseReport(input:unknown,day:string){
 const walk=(value:unknown,depth:number):void=>{
  if(depth>6)throw Error("Unexpected expense nesting");
  if(Array.isArray(value)){
   if(value.length>=10000)throw Error("Possible truncation");
   for(const item of value){
    if(!campaignIds(item).length)throw Error("Missing expense campaign ID");
    walk(item,depth+1);
   }
  }else if(value&&typeof value==="object"){
   const row=value as Record<string,unknown>;
   if(row.hasNext===true||row.hasMore===true||row.nextPageToken||row.nextCursor)throw Error("Incomplete expense report");
   for(const key of ["date","dateFrom","dateTo"]){
    const date=row[key];
    if(typeof date==="string"&&/^\d{4}-\d\d-\d\d/.test(date)&&date.slice(0,10)!==day)throw Error("Expense date mismatch");
   }
   for(const key of ["report","rows","list","data","items","campaigns","result","statistics","expenses","daily"]){
    if(row[key]!=null)walk(row[key],depth+1);
   }
  }
 };
 walk(input,0);
}

export function expenseQueuePlan(day:string,selected:string[],tasks:(Task&{metrics_ready:boolean;rows_saved:number})[],facts:string[]){
 const keep=new Set([...selected,...facts]);
 if(!selected.length||selected.length>3000||!tasks.length||
   [...keep].some(id=>!/^\d{4,20}$/.test(id))||
   tasks.some(t=>t.day!==day||t.date_to!==day))throw Error("Invalid daily selection");
 const existing=new Set(tasks.map(t=>t.campaign_id));
 const add=selected.filter(id=>!existing.has(id));
 const drop=tasks.filter(t=>!keep.has(t.campaign_id)&&t.status==="pending"&&t.last_error===null&&
   t.report_uuid===null&&t.rows_saved===0&&t.metrics_ready===false);
 return {add,drop};
}

export async function rebuildOzonQueue(day:string,actor:string,expected:string){
 const db=createAdminClient(),now=new Date(),until=new Date(now.getTime()+180000).toISOString();
 const control="ozon_finance_ad_worker_control",table="ozon_finance_ad_campaign_tasks";
 const claim=await db.from(control).update({lease_until:until,updated_at:now.toISOString()})
  .eq("account_key","main").lte("lease_until",now.toISOString())
  .select("last_phase,retry_after").maybeSingle();
 if(claim.error||!claim.data)return {ok:false,error:"Обработчик занят. Повторите позже."};
 try{
  if(["auth_failed","ozon_global_quota"].includes(claim.data.last_phase)&&Date.parse(claim.data.retry_after)>Date.now())
   return {ok:false,error:"Действует ограничение Ozon. Повторите позже."};
  const job=await db.from("ozon_finance_ad_sync_jobs").select("id").eq("account_key","main")
   .eq("date_from",day).eq("date_to",day).in("status",["pending","running","failed"]).maybeSingle();
  if(job.error||!job.data)return {ok:false,error:"Нет открытой очереди за выбранный день."};
  const id=job.data.id;
  const data=await (await api(await token(),"/api/client/statistics/expense/json?dateFrom="+day+"&dateTo="+day)).json();
  checkExpenseReport(data,day);
  const selected=campaignIds(data);
  if(!selected.length||(await expenseFingerprint(day,selected))!==expected)
   return {ok:false,error:"Отчёт расходов изменился или недоступен. Проверьте отбор заново."};
  const tasks:(Task&{metrics_ready:boolean;rows_saved:number})[]=[],facts=new Set<string>();
  for(let offset=0;;offset+=1000){
   const r=await db.from(table).select("id,job_id,campaign_id,day,date_to,status,report_uuid,last_error,metrics_ready,rows_saved")
    .eq("job_id",id).order("id").range(offset,offset+999);
   if(r.error)throw r.error;
   tasks.push(...r.data);
   if(r.data.length<1000)break;
  }
  for(let offset=0;;offset+=1000){
   const r=await db.from("ozon_finance_ad_sku_daily").select("campaign_id")
    .eq("account_key","main").eq("day",day).order("campaign_id").order("sku").range(offset,offset+999);
   if(r.error)throw r.error;
   for(const row of r.data)facts.add(String(row.campaign_id));
   if(r.data.length<1000)break;
  }
  const current=await db.rpc("ozon_seller_campaigns",{p_from:day,p_to:day});
  if(current.error)throw current.error;
  const confirmed=current.data.days.includes(day);
  const required:string[]=confirmed?current.data.charges.filter((x:{type_id:string;valid:boolean;campaign:string;cents:number})=>
    x.type_id==="41"&&x.valid&&x.cents&&/^\d{4,20}$/.test(x.campaign)).map((x:{campaign:string})=>x.campaign):selected;
  if(!required.length)return {ok:false,error:"Нет подтверждённых кампаний Seller"};
  const {add,drop}=expenseQueuePlan(day,required,tasks.filter(t=>t.campaign_id!=="CPO_SELECTED"),[...facts]);
  const audit=await db.from("app_audit_events").insert({module:"system",action:"ozon_ad_rebuild_plan",
   result:"success",object_type:"system_route",object_id:"/api/agents/ozon-finance-ads",actor_id:actor,
   title:"План пересборки очереди Ozon",details:{day,job_id:id,selected:required,add,remove:drop.map(t=>t.campaign_id)}});
  if(audit.error)throw audit.error;
  for(let i=0;i<add.length;i+=200){
   const saved=await db.from(table).upsert(add.slice(i,i+200).map(campaign_id=>({
    job_id:id,campaign_id,day,date_to:day,status:"pending"
   })),{onConflict:"job_id,campaign_id,day",ignoreDuplicates:true});
   if(saved.error)throw saved.error;
  }
  let removed=0;
  for(let i=0;i<drop.length;i+=100){
   if(Date.now()>Date.parse(until)-30000)throw Error("Lease expiring");
   const batch=drop.slice(i,i+100);
   const result=await db.from(table).delete().eq("job_id",id).eq("day",day).eq("date_to",day)
    .eq("status","pending").eq("metrics_ready",false).eq("rows_saved",0)
    .is("report_uuid",null).is("last_error",null).in("id",batch.map(t=>t.id)).select("id");
   if(result.error||result.data.length!==batch.length)throw Error("Queue changed");
   removed+=result.data.length;
  }
  const summary={selected:required.length,removed,added:add.length,total:tasks.length+add.length-removed,
   completed:tasks.filter(t=>t.status==="complete"&&t.metrics_ready).length};
  await db.from("app_audit_events").insert({module:"system",action:"ozon_ad_discovery",result:"success",
   object_type:"system_route",object_id:"/api/agents/ozon-finance-ads",actor_id:actor,title:"Очередь Ozon пересобрана",
   details:{...summary,selected:summary.total,expense:required.length,source:confirmed?"seller_unit_number":"expense",report_from:day,report_to:day}});
  return {ok:true,...summary};
 }finally{
  await db.from(control).update({lease_until:new Date().toISOString()}).eq("account_key","main").eq("lease_until",until);
 }
}
