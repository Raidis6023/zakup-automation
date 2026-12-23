import { finance,scopeFor } from "@/lib/workspace/policy";
import { financeDays, recoveryEnd, recoveryStart } from "@/lib/server/november-finance-recovery";
import { getIntegrationSecret } from "@/lib/integrations/secrets";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/admin";
import { createClient } from "../../../../lib/supabase/server";
import { runAuxiliarySync } from "../wb-finance-aux-sync/route";
import {exclusiveOperation} from "@/lib/server/operation-guard";
import {parseFinanceJson,financeBody,normalizeFinanceReports,missingReportDays,validateFinancePage,verifyFinanceTotals} from "@/lib/wb/finance-cursor.mjs";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;
const PAGE_SIZE=100000;
const BATCH=200;
type Job={run_day:string;date_from:string;date_to:string;status:string;next_offset:number;rows_saved:number;retry_at:string|null;updated_at:string;last_error?:string|null};
const date=(v:Date)=>v.toISOString().slice(0,10);
const shift=(d:string,delta:number)=>date(new Date(Date.parse(d+"T00:00:00Z")+delta*86400000));
// Reporting day rolls forward only at 06:00 Krasnoyarsk, not at midnight.
const todayKras=()=>date(new Date(Date.now()+3600000));
const reply=(obj:object,status=200)=>NextResponse.json(obj,{status,headers:{"Cache-Control":"no-store"}});
async function adminAccess(){const session=await createClient();const {data:{user}}=await session.auth.getUser();if(!user)throw Error("Требуется авторизация");const db=createAdminClient();const {data,error}=await db.from("work_role_access").select("system_role,category_marketplace,admin_level,is_blocked,permissions").eq("user_id",user.id).maybeSingle();if(error||!data||data.is_blocked||!finance(scopeFor(data), "wb", true))throw Error("Недостаточно прав для финансовой аналитики");}
const PREFIX="PANDA_WB_RRD_V1:";
type Report={id:string;from:string;to:string;type:number;currency:string;totals:Record<string,string>};
type Checkpoint={v:number;from:string;to:string;period:"daily"|"weekly";phase:"list"|"detail"|"publish";listOffset:number;reports:Report[];cursor:string;seen:Record<string,number>;sums:Record<string,Record<string,string|null>>;days:Record<string,number>;pages:number;error?:string};
const initial=(from:string,to:string,period:"daily"|"weekly"):Checkpoint=>({v:1,from,to,period,phase:"list",listOffset:0,reports:[],cursor:"0",seen:{},sums:{},days:{},pages:0});
function readCheckpoint(job:Job,period:"daily"|"weekly"):Checkpoint|null{
 if(!job.last_error?.startsWith(PREFIX))return null;
 const x=JSON.parse(job.last_error.slice(PREFIX.length)) as Checkpoint;
 if(x.v!==1||x.from!==job.date_from||x.to!==job.date_to||x.period!==period||!["list","detail","publish"].includes(x.phase)||!Array.isArray(x.reports)||!Number.isSafeInteger(x.listOffset)||x.listOffset<0||
  !/^(0|[1-9]\d{0,18})$/.test(x.cursor)||!x.seen||!x.sums||!x.days||!Number.isSafeInteger(x.pages))throw Error("WB_FINANCE_CHECKPOINT_INVALID");
 return x;
}
// Recover only the scheduler's daily cache. Never trust a legacy offset or
// republish a legacy completed source; published rows live in separate tables.
async function reconcileScheduledComplete(db:ReturnType<typeof createAdminClient>,job:Job,from:string,to:string){
 const scope={report_from:from,report_to:to};
 const fail=()=>reply({ok:false,diagnostic_code:"DATABASE",diagnostic_step:"finance_coverage",provider_http_status:null,...scope},503);
 const snapshots=await db.from("wb_finance_daily_snapshots")
  .select("snapshot_day,source_run_day,line_count,captured_at").gte("snapshot_day",from).lte("snapshot_day",to).abortSignal(AbortSignal.timeout(8000));
 if(snapshots.error||!Array.isArray(snapshots.data))return fail();
 const byDay=new Map(snapshots.data.map(row=>[row.snapshot_day,row]));
 const expected=financeDays(from,to),missing:string[]=[];
 let publishedRows=0;
 // An existing snapshot is evidence of prior publication, not evidence that
 // the current database rows still exist. Exact HEAD counts are bounded and
 // do not transfer the financial payload. Zero is not evidence of coverage.
 for(let i=0;i<expected.length;i+=4){
  const checks=await Promise.all(expected.slice(i,i+4).map(async day=>{
   const snapshot=byDay.get(day),n=Number(snapshot?.line_count);
   const afterClose=Date.parse(shift(day,1)+"T00:00:00+03:00");
   if(!snapshot||!Number.isSafeInteger(n)||n<=0||typeof snapshot.source_run_day!=="string"||
    !Number.isFinite(Date.parse(snapshot.captured_at))||Date.parse(snapshot.captured_at)<afterClose)return {day,missing:true,rows:0,error:false};
   const [all,same]=await Promise.all([
    db.from("wb_finance_daily_lines").select("line_index",{head:true,count:"exact"}).eq("snapshot_day",day).abortSignal(AbortSignal.timeout(8000)),
    db.from("wb_finance_daily_lines").select("line_index",{head:true,count:"exact"}).eq("snapshot_day",day).eq("source_run_day",snapshot.source_run_day).abortSignal(AbortSignal.timeout(8000))
   ]);
   if(all.error||same.error||!Number.isSafeInteger(all.count)||!Number.isSafeInteger(same.count))return {day,missing:false,rows:0,error:true};
   return {day,missing:all.count!==n||same.count!==n,rows:n,error:false};
  }));
  if(checks.some(x=>x.error))return fail();
  for(const x of checks){if(x.missing)missing.push(x.day);else publishedRows+=x.rows;}
 }
 // Revisit late invoices one day at a time. A fresh snapshot is the
 // checkpoint, so a scheduler restart will not replay completed refreshes.
 const midnight=Date.parse(job.run_day+"T00:00:00+07:00");
 const correction=job.last_error?.startsWith(PREFIX)&&!missing.length?
  [3,6,9,16,23,28].map(age=>shift(job.run_day,-age))
   .find(d=>Date.parse(byDay.get(d)?.captured_at??"")<midnight):undefined;
 if(!missing.length&&!correction)return reply({ok:true,status:"complete",from,to,...scope,rowsSaved:publishedRows,verified_coverage:true,legacy_reused:!job.last_error?.startsWith(PREFIX)});
 // Reuse the current day's job identity, with compare-and-set against the
 // exact inspected job. Do not delete any rows here. Old staging is
 // overwritten from offset zero only as new validated pages arrive; existing
 // published rows and their snapshots remain intact until the existing
 // transactional publisher is invoked after provider reconciliation.
 const restartFrom=missing.includes(to)?to:missing[0]??correction!;
 const cp=initial(restartFrom,restartFrom,"daily");
 const retryAt=new Date(Math.max(Date.now()+60000,Date.parse(job.retry_at??"")||0)).toISOString();
 const reset=await db.from("wb_finance_cache_jobs").update({
  date_from:restartFrom,date_to:restartFrom,status:"waiting",next_offset:0,rows_saved:0,completed_at:null,
  retry_at:retryAt,last_error:PREFIX+JSON.stringify(cp),updated_at:new Date().toISOString()
 }).eq("run_day",job.run_day).eq("status","complete").eq("updated_at",job.updated_at).select("run_day").abortSignal(AbortSignal.timeout(8000));
 if(reset.error)return reply({ok:false,diagnostic_code:"DATABASE",diagnostic_step:"finance_legacy_recovery",provider_http_status:null,missing_report_days:missing,...scope},503);
 if(!reset.data?.length)return reply({ok:true,status:"busy",diagnostic_code:"BUSY",diagnostic_step:"finance_job_lock",provider_http_status:null,retryAt,...scope});
 return reply({ok:true,status:"recovery_scheduled",diagnostic_code:"REPORT_RECONCILIATION",diagnostic_step:"finance_legacy_recovery",provider_http_status:null,
  from:restartFrom,to:restartFrom,report_from:restartFrom,report_to:restartFrom,finance_phase:"list",rowsSaved:0,pages_processed:0,missing_report_days:missing,retryAt});
}
async function work(req:NextRequest,_attempt:number,_started:number,history?:{run_day:string;from:string;to:string},scheduledRecovery=false){
 if(!process.env.CRON_SECRET||req.headers.get("authorization")!=="Bearer "+process.env.CRON_SECRET)return reply({ok:false,error:"Unauthorized"},401);
 const token=await getIntegrationSecret("wb_finance_token");
 if(!token)return reply({ok:false,error:"Missing WB_FINANCE_TOKEN",diagnostic_code:"AUTH",diagnostic_step:"finance_token",provider_http_status:null},503);
 return exclusiveOperation("wb-finance-detailed",()=>loadFinance(token,history,scheduledRecovery),()=>reply({ok:true,status:"busy",diagnostic_code:"BUSY",retryAt:new Date(Date.now()+60000).toISOString()}));
}
async function loadFinance(token:string,history?:{run_day:string;from:string;to:string},scheduledRecovery=false){
 const db=createAdminClient(),currentDay=todayKras(),day=history?.run_day??currentDay;
 let to=history?.to??shift(currentDay,-1);
 const period=history?"weekly":"daily";
 let from=history?.from??shift(currentDay,-31);
 const read=await db.from("wb_finance_cache_jobs").select("*").eq("run_day",day).maybeSingle();
 if(read.error)return reply({ok:false,error:"Не удалось прочитать финансовое задание WB",diagnostic_code:"DATABASE",diagnostic_step:"finance_job_read",provider_http_status:null},503);
 let job=read.data as Job|null;
 if(job?.status==="complete"){
  // A legacy job may have been published by an older source or only partly
  // published. Scheduled recovery checks actual daily coverage, not source
  // run_day ordering. The old manual path remains unchanged.
  if(scheduledRecovery&&!history&&!job.last_error?.startsWith(PREFIX))return reconcileScheduledComplete(db,job,from,to);
  // A completed legacy job must not be rewritten or silently republished.
  const published=await db.from("wb_finance_daily_snapshots").select("snapshot_day").gte("source_run_day",job.run_day).gte("snapshot_day",job.date_from).lte("snapshot_day",job.date_to);
  if(published.error)return reply({ok:false,error:"Не удалось проверить опубликованные финансы WB",diagnostic_code:"DATABASE",diagnostic_step:"finance_coverage",provider_http_status:null},503);
  const covered=new Set((published.data??[]).map(x=>x.snapshot_day));
  if(financeDays(job.date_from,job.date_to).some(d=>!covered.has(d))){
   if(!job.last_error?.startsWith(PREFIX))return reply({ok:false,status:"legacy_unverified",error:"Старый финансовый кэш требует сверки перед повторной публикацией"},503);
   const p=await db.rpc("finance_publish_wb_daily",{p_run_day:job.run_day});
   if(p.error)return reply({ok:false,status:"complete_unpublished",error:p.error.message,diagnostic_code:"DATABASE",diagnostic_step:"finance_publish",provider_http_status:null},503);
  }
  // A current-format job can be complete for its own range but still leave
  // other dates missing in the rolling window. Repair those gaps as well,
  // rather than returning an eternal "complete source / incomplete stage".
  if(scheduledRecovery&&!history)return reconcileScheduledComplete(db,job,from,to);
  return reply({ok:true,status:"complete",from:job.date_from,to:job.date_to,rowsSaved:job.rows_saved});
 }
 if(job?.retry_at&&Date.parse(job.retry_at)>Date.now())return reply({ok:true,status:"waiting",from:job.date_from,to:job.date_to,rowsSaved:job.rows_saved,retryAt:job.retry_at});
 if(job?.status==="running"&&Date.parse(job.updated_at)>Date.now()-300000)return reply({ok:true,status:"busy",retryAt:new Date(Date.parse(job.updated_at)+300000).toISOString()});
 if(!history&&!job?.last_error?.startsWith(PREFIX)){
  // Do not repeatedly download verified older days merely because the
  // daily report for yesterday is still being formed.
  const snapshots=await db.from("wb_finance_daily_snapshots").select("snapshot_day,line_count").gte("snapshot_day",from).lte("snapshot_day",to);
  if(snapshots.error)return reply({ok:false,error:"Не удалось проверить финансовые даты WB",diagnostic_code:"DATABASE",diagnostic_step:"finance_coverage",provider_http_status:null},503);
  const known=new Set((snapshots.data??[]).filter(x=>Number(x.line_count)>0).map(x=>x.snapshot_day));
  from=scheduledRecovery&&!known.has(to)?to:financeDays(from,to).find(d=>!known.has(d))??to;
  if(scheduledRecovery)to=from;
 }
 let cp:Checkpoint;
 try{
  if(job&&history&&(job.date_from!==from||job.date_to!==to))throw Error("Ключ исторического задания занят другим периодом");
  cp=job?readCheckpoint(job,period)??initial(from,to,period):initial(from,to,period);
 }catch(e){return reply({ok:false,error:e instanceof Error?e.message:"Не удалось прочитать контрольную точку",diagnostic_code:"REPORT_PARSE_FAILED",diagnostic_step:"finance_checkpoint",provider_http_status:null},503);}
 from=cp.from;
 if(!history&&cp.from===cp.to&&cp.to<to&&cp.from>=shift(currentDay,-31))to=cp.to;
 if(cp.to!==to)return reply({ok:false,error:"Период финансового задания изменился",diagnostic_code:"REPORT_PARSE_FAILED",diagnostic_step:"finance_checkpoint",provider_http_status:null,report_from:cp.from,report_to:cp.to,finance_phase:cp.phase},409);
 // Legacy partial offset is not a valid rrdId. Restart only unpublished
 // staging rows, keeping all published daily snapshots intact.
 if(!job){
  const created=await db.from("wb_finance_cache_jobs").insert({run_day:day,date_from:from,date_to:to,status:"pending",next_offset:0,rows_saved:0,last_error:PREFIX+JSON.stringify(cp)}).select("*").single();
  if(created.error||!created.data)return reply({ok:false,error:"Не удалось создать финансовое задание",diagnostic_code:"DATABASE",diagnostic_step:"finance_job_create",provider_http_status:null},503);
  job=created.data as Job;
 }
 const migrated=!!job.last_error?.startsWith(PREFIX);
 let rowsSaved=migrated?job.rows_saved:0;
 const claimedAt=new Date().toISOString();
 const locked=await db.from("wb_finance_cache_jobs").update({status:"running",date_from:from,date_to:to,next_offset:rowsSaved,rows_saved:rowsSaved,last_error:PREFIX+JSON.stringify(cp),updated_at:claimedAt})
  .eq("run_day",day).eq("status",job.status).eq("updated_at",job.updated_at).select("run_day");
 if(locked.error)return reply({ok:false,error:"Не удалось сохранить блокировку финансов WB",diagnostic_code:"DATABASE",diagnostic_step:"finance_job_lock",provider_http_status:null},503);
 if(!locked.data?.length)return reply({ok:true,status:"busy",retryAt:new Date(Date.now()+60000).toISOString()});
 const persist=async(status:string,retryAt:string|null,extra:Record<string,unknown>={})=>{
  const result=await db.from("wb_finance_cache_jobs").update({status,next_offset:rowsSaved,rows_saved:rowsSaved,last_error:PREFIX+JSON.stringify(cp),retry_at:retryAt,updated_at:new Date().toISOString(),...extra}).eq("run_day",day);
  if(result.error)throw Error("WB Finance checkpoint: "+result.error.message);
 };
 const path=cp.phase==="list"?"/api/finance/v1/sales-reports/list":"/api/finance/v1/sales-reports/detailed";
 const facts=()=>({from,to,report_from:from,report_to:to,period,rowsSaved,pages_processed:cp.pages,processed:rowsSaved,report_count:cp.reports.length,finance_phase:cp.phase,provider_path:path});
 try{
  if(cp.phase==="publish"){
   const trim=await db.from("wb_finance_cache_lines").delete().eq("run_day",day).gte("line_index",rowsSaved);
   if(trim.error)throw Error("Не удалось удалить остаток неподтверждённой черновой страницы");
   await persist("complete",null,{completed_at:new Date().toISOString()});
   const published=await db.rpc("finance_publish_wb_daily",{p_run_day:day});
   if(published.error)return reply({ok:false,status:"complete_unpublished",error:published.error.message,diagnostic_code:"DATABASE",diagnostic_step:"finance_publish",provider_http_status:null,...facts()},503);
   if(scheduledRecovery&&!history)return reply({ok:true,status:"published",...facts(),retryAt:new Date(Date.now()+60000).toISOString()});
   return reply({ok:true,status:"complete",...facts()});
  }
  const slot=await db.from("wb_sync_state").select("next_allowed_at,last_http_status").eq("sync_key","finance_detailed").maybeSingle();
  if(slot.error)throw Error("Не удалось проверить общий лимит финансов WB");
  if(slot.data?.next_allowed_at&&Date.parse(slot.data.next_allowed_at)>Date.now()){
   await persist("waiting",slot.data.next_allowed_at);
   return reply({ok:true,status:"cooldown",retryAt:slot.data.next_allowed_at,...facts(),provider_http_status:null});
  }
  // 80s for personal/service, 12h for a plain base token. The same guard
  // is shared with the legacy manual endpoint, not one guard per report.
  let interval=80000;
  try{if(JSON.parse(Buffer.from(token.split(".")[1],"base64url").toString("utf8"))?.acc===1)interval=43200000;}catch{}
  const reserve=new Date(Date.now()+interval).toISOString();
  const reserved=await db.from("wb_sync_state").upsert({sync_key:"finance_detailed",next_allowed_at:reserve,last_attempt_at:new Date().toISOString(),last_message:"WB finance "+cp.phase,updated_at:new Date().toISOString()},{onConflict:"sync_key"});
  if(reserved.error)throw Error("Не удалось сохранить лимит финансов WB");
  const response=await fetch("https://finance-api.wildberries.ru"+path,{method:"POST",cache:"no-store",headers:{Authorization:token,"Content-Type":"application/json"},
   body:cp.phase==="list"?JSON.stringify({dateFrom:from,dateTo:to,period,limit:1000,offset:cp.listOffset}):financeBody(from,to,period,cp.cursor,PAGE_SIZE),signal:AbortSignal.timeout(48000)});
  if(response.status===429){
   const raw=response.headers.get("X-RateLimit-Retry")??response.headers.get("Retry-After"),remote=raw&&/^\d+$/.test(raw)?Date.now()+Number(raw)*1000+2000:Date.parse(raw??"");
   const retryAt=new Date(Math.max(Date.parse(reserve),Number.isFinite(remote)&&remote<Date.now()+7*86400000?remote:0)).toISOString();
   const saved=await db.from("wb_sync_state").upsert({sync_key:"finance_detailed",next_allowed_at:retryAt,last_http_status:429,last_message:"WB finance 429",updated_at:new Date().toISOString()},{onConflict:"sync_key"});
   if(saved.error)throw Error("Не удалось сохранить лимит WB");
   await persist("waiting",retryAt);return reply({ok:true,status:"rate_limited",diagnostic_code:"RATE_LIMIT",provider_http_status:429,retryAt,...facts()});
  }
  if(response.status!==204&&!response.ok){
   const retryAt=new Date(Date.now()+([401,403].includes(response.status)?21600000:900000)).toISOString();
   cp.error="WB Finance HTTP "+response.status;await persist("waiting",retryAt);
   return reply({ok:false,diagnostic_code:[401,403].includes(response.status)?"AUTH":"PROVIDER_HTTP",provider_http_status:response.status,retryAt,...facts(),error:cp.error},503);
  }
  if(cp.phase==="list"){
   if(response.status===204){
    const missing=missingReportDays(from,to,cp.reports);
    if(missing.length){
     cp=initial(from,to,period);cp.error="WB не сформировал отчёты за "+missing.join(", ");
     const retryAt=new Date(Math.max(Date.parse(reserve),Date.now()+3600000)).toISOString();
     await persist("waiting",retryAt);
     return reply({ok:true,status:"reports_not_ready",diagnostic_code:"REPORT_NOT_READY",provider_http_status:204,missing_report_days:missing,retryAt,...facts()});
    }
    cp.phase="detail";delete cp.error;await persist("waiting",reserve);
    return reply({ok:true,status:"waiting",retryAt:reserve,...facts()});
   }
   const reports=normalizeFinanceReports(parseFinanceJson(await response.text()),from,to) as Report[];
   const seen=new Set(cp.reports.map(r=>r.id));
   for(const r of reports){if(seen.has(r.id))throw Error("WB_FINANCE_REPEATED_REPORT_LIST");seen.add(r.id);}
   if(seen.size>2000)throw Error("WB_FINANCE_REPORT_LIST_TOO_LARGE");
   cp.reports.push(...reports);cp.listOffset+=reports.length;cp.pages++;delete cp.error;
   await persist("waiting",reserve);return reply({ok:true,status:"waiting",retryAt:reserve,...facts()});
  }
  if(response.status===204){
   const check=verifyFinanceTotals(cp,from,to);
   const prior=await db.from("wb_finance_daily_snapshots").select("snapshot_day,line_count").gte("snapshot_day",from).lte("snapshot_day",to);
   if(prior.error)throw Error("Не удалось проверить сохранённые финансовые дни");
   const lost=(prior.data??[]).filter(x=>Number(x.line_count)>0&&!cp.days[x.snapshot_day]);
   if(!rowsSaved||check.absent.length||check.differences.length||lost.length){
    // No invented zero days or double counting across reporting periods.
    // Retry a fresh list and detail sequence after upstream data stabilizes.
    const mismatch={missing_reports:check.absent.length,differences:check.differences.length,uncompared:check.uncompared.length,missing_report_days:lost.map(x=>x.snapshot_day)};
    rowsSaved=0;cp=initial(from,to,period);cp.error="WB_FINANCE_RECONCILIATION_REQUIRED";
    const retryAt=new Date(Math.max(Date.parse(reserve),Date.now()+3600000)).toISOString();
    await persist("waiting",retryAt);
    return reply({ok:true,status:"reconciliation_required",diagnostic_code:"REPORT_RECONCILIATION",provider_http_status:204,retryAt,...facts(),...mismatch});
   }
   cp.phase="publish";delete cp.error;await persist("waiting",null);
   return reply({ok:true,status:"waiting",...facts(),reconciliation:check});
  }
  const raw=parseFinanceJson(await response.text());
  if(!Array.isArray(raw)||raw.length>PAGE_SIZE)throw Error("WB_FINANCE_INVALID_PAGE");
  const next=validateFinancePage(raw,cp,from,to) as Checkpoint;
  for(let p=0;p<raw.length;p+=BATCH){
   const rows=raw.slice(p,p+BATCH).map((payload:unknown,i:number)=>({run_day:day,line_index:rowsSaved+p+i,payload}));
   const saved=await db.from("wb_finance_cache_lines").upsert(rows,{onConflict:"run_day,line_index"});if(saved.error)throw Error("WB Finance staging write: "+saved.error.message);
  }
  rowsSaved+=raw.length;cp=next;cp.pages++;delete cp.error;
  await persist("waiting",reserve);
  return reply({ok:true,status:"waiting",retryAt:reserve,...facts()});
 }catch(e){
  const error=e instanceof Error?e.message:"WB Finance failed";
  cp.error=error.slice(0,200);const retryAt=new Date(Date.now()+900000).toISOString();
  try{await persist("failed",retryAt);}catch{/* keep durable prior checkpoint */}
  return reply({ok:false,error:cp.error,retryAt,...facts(),diagnostic_code:/WB_FINANCE_|JSON|SyntaxError/i.test(error)?"REPORT_PARSE_FAILED":/fetch failed|timeout|ECONNRESET|ENOTFOUND/i.test(error)?"NETWORK":/WB Finance checkpoint|WB Finance staging write|Не удалось/.test(error)?"DATABASE":"UNCONFIRMED",diagnostic_step:/checkpoint/i.test(error)?"finance_checkpoint":/staging write/i.test(error)?"finance_staging":/WB_FINANCE_|JSON|SyntaxError/i.test(error)?"finance_parse":"finance_provider",provider_http_status:null},503);
 }
}
// Daily financial sync and historical recovery are separate requests, so the
// second report cannot hit the same WB finance rate limit at midnight.
async function runAll(req:NextRequest, scheduled=false){
 const [financeResponse,auxiliary]=await Promise.all([work(req,0,Date.now()),runAuxiliarySync(scheduled?'core':'all',scheduled)]);
 const finance=await financeResponse.json();
 const ok=financeResponse.ok&&auxiliary.ok;
 const db=createAdminClient(),to=shift(todayKras(),-1);
 async function covered(table:string,count:number){
  const query=db.from(table).select('snapshot_day').gte('snapshot_day',shift(to,1-count)).lte('snapshot_day',to);
  const {data,error}=await (table==='wb_finance_daily_snapshots'?query.gt('line_count',0):query);
  if(error)throw error;
  const days=new Set((data??[]).map(x=>x.snapshot_day));
  return Array.from({length:count},(_,i)=>shift(to,i+1-count)).filter(day=>!days.has(day));
 }
 const [financeCoverage,adsCoverage,storageCoverage]=await Promise.all([covered('wb_finance_daily_snapshots',31),scheduled?Promise.resolve(null):covered('wb_finance_ad_snapshots',28),covered('wb_finance_storage_snapshots',28)]);
 return reply({ok,finance,auxiliary,...(typeof finance.retryAt==="string"&&finance.status!=="complete"?{retryAt:finance.retryAt}:{}),...(scheduled?{advertising_separate:true}:{}),finance_coverage_complete:financeCoverage.length===0,finance_missing_days:financeCoverage,...(adsCoverage?{ads_coverage_complete:adsCoverage.length===0,ads_missing_days:adsCoverage}:{}),storage_coverage_complete:storageCoverage.length===0,storage_missing_days:storageCoverage,backfill:{status:'separate_daily_job',period:recoveryStart+' – '+recoveryEnd}},ok?200:503);
}
async function runHistoricalWbFinance(req:NextRequest){
 const db=createAdminClient();
 const periods=[
  {run_day:'2026-01-01',from:recoveryStart,to:'2026-11-16'},
  {run_day:'2026-01-02',from:'2026-11-17',to:recoveryEnd},
 ];
 for(const period of periods){
  if(period.to>=todayKras())continue;
  const {data,error}=await db.from('wb_finance_daily_snapshots').select('snapshot_day')
   .gte('snapshot_day',period.from).lte('snapshot_day',period.to);
  if(error)return reply({ok:false,error:error.message},503);
  if(new Set((data??[]).map(row=>row.snapshot_day)).size<financeDays(period.from,period.to).length)
   return work(req,0,Date.now(),period);
 }
 const target=['2026-10-01','2026-10-02'];
 const snapshots=await db.from('wb_finance_daily_snapshots').select('snapshot_day').in('snapshot_day',target);
 if(snapshots.error)return reply({ok:false,error:snapshots.error.message},503);
 if((snapshots.data??[]).length===2)return reply({ok:true,status:'complete',period:target});
 return work(req,0,Date.now(),{run_day:'2026-10-30',from:'2026-10-01',to:'2026-10-02'});
}
// v8 component execution: only one due operation per request. The runner
// supplies the already verified components for this reporting cycle.
async function runScheduledComponent(req:NextRequest,component:"finance"|"orders"|"storage"){
 const names=["finance","orders","storage"] as const;
 const completed=new Set((req.headers.get("X-Panda-Scheduler-Completed")??"").split(","));
 const results:Record<string,Record<string,unknown>>={};
 for(const n of names)if(n!==component)results[n]={ok:true,complete:completed.has(n),status:completed.has(n)?"complete":"pending"};
 const to=shift(todayKras(),-1);
 let value:Record<string,unknown>,status=200;
 try{
  if(component==="finance"){
   const response=await work(req,0,Date.now(),undefined,true);
   value=await response.json();status=response.status;
   if(value.ok===true&&value.status==="complete"&&value.to===to&&value.verified_coverage===true)value.complete=true;
   else if(value.ok===true&&value.status==="complete"&&value.to===to){
    const r=await createAdminClient().from("wb_finance_daily_snapshots").select("snapshot_day").gte("snapshot_day",shift(to,-30)).lte("snapshot_day",to).gt("line_count",0);
    if(r.error){value={ok:false,diagnostic_code:"DATABASE",diagnostic_step:"finance_coverage",provider_http_status:null};status=503;}
    else value.complete=new Set((r.data??[]).map(x=>x.snapshot_day)).size===31;
   }
  }else{
   const result=await runAuxiliarySync(component,true);
   const part=component==="orders"&&"orders" in result?result.orders:component==="storage"&&"storage" in result?result.storage:null;
   value=part&&typeof part==="object"?{...part}:{ok:false,diagnostic_code:"UNCONFIRMED"};
   if(component==="storage"&&value.ok===true){
    const r=await createAdminClient().from("wb_finance_storage_snapshots").select("snapshot_day").gte("snapshot_day",shift(to,-27)).lte("snapshot_day",to);
    if(r.error)value={ok:false,diagnostic_code:"DATABASE",diagnostic_step:"storage_read",provider_http_status:null};
    else value.complete=new Set((r.data??[]).map(x=>x.snapshot_day)).size===28;
   }
   status=value.ok===true?200:503;
  }
 }catch(e){
  const error=e as {message?:string;name?:string;code?:string}|null;
  const network=error?.name==="TimeoutError"||/fetch failed|timeout|ECONNRESET|ENOTFOUND/i.test(error?.message??"");
  value={ok:false,diagnostic_code:network?"NETWORK":error?.code?"DATABASE":"UNCONFIRMED",diagnostic_step:"handler_exception",provider_http_status:null};
  status=503;
 }
 results[component]={...value,component,complete:value.ok===true&&value.complete===true};
 return reply({ok:value.ok===true,wb_components:true,performed_component:component,results,retryAt:typeof value.retryAt==="string"?value.retryAt:null},status);
}
async function executeSchedulerGet(req:NextRequest){
 if(!process.env.CRON_SECRET||req.headers.get("authorization")!=="Bearer "+process.env.CRON_SECRET)return reply({ok:false,error:"Unauthorized"},401);
 if(req.nextUrl.searchParams.get("history")==="1")return runHistoricalWbFinance(req);
 const component=req.headers.get("X-Panda-Scheduler-Component");
 if(req.headers.get("X-Panda-Scheduler-Engine")==="8"&&req.headers.get("X-Panda-Scheduler-Attempt")&&(component==="finance"||component==="orders"||component==="storage"))return runScheduledComponent(req,component);
 return runAll(req,Boolean(req.headers.get("X-Panda-Scheduler-Attempt")));
}
export async function POST(req:NextRequest){try{await adminAccess();const secret=process.env.CRON_SECRET;if(!secret)return reply({ok:false,error:"Не найден CRON_SECRET"},503);const internal=new NextRequest(req.url,{method:"GET",headers:{authorization:"Bearer "+secret}});return runAll(internal);}catch(e){return reply({ok:false,error:e instanceof Error?e.message:String(e)},403);}}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/wb-finance-cron" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/wb-finance-cron",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
