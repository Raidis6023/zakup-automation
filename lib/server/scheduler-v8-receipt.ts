import "server-only";
import {createAdminClient} from "@/lib/supabase/admin";
import {STAGES,reportDay,classifyResult,promotionWarning,componentResult,advertisingBackgroundRoute,advertisingDailyInvalidated} from "@/infra/scheduler/status.mjs";
import {parseSchedulerAttemptKey} from "@/infra/scheduler/reconciliation.mjs";

// A receipt confirms that the specific handler returned, not that data coverage
// is complete. Never release an uncertain lane using unrelated audit events.
export async function withSchedulerV8Receipt<T extends Response>(route:string,request:Request,work:()=>Promise<T>):Promise<T>{
 const key=request.headers.get("X-Panda-Scheduler-Attempt"),attemptAt=parseSchedulerAttemptKey(key);
 const valid=request.method==="GET"&&request.headers.get("X-Panda-Scheduler-Engine")==="8"&&request.headers.get("X-Panda-Scheduler-Route")===route&&!!process.env.CRON_SECRET&&request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET&&STAGES.some(row=>row[1]===route)&&attemptAt!==null&&attemptAt<=Date.now()&&Date.now()-attemptAt<86400000;
 const response=await work().catch(error=>{if(!valid)throw error;return Response.json({ok:false,diagnostic_code:"UNCONFIRMED",diagnostic_step:"handler_exception",provider_http_status:null},{status:503}) as T;});
 if(!valid||attemptAt===null)return response;
 try{
  const body=await response.clone().json();
  if(!body||typeof body!=="object")return response;
  const target=new Date(Date.parse(reportDay(new Date(attemptAt))+"T00:00:00Z")-86400000).toISOString().slice(0,10);
  const classified=classifyResult(route,response.ok&&body.ok!==false,body,target,response.status);
  const now=Date.now(),header=response.headers.get("Retry-After");
  const headerAt=header&&/^\d+$/.test(header)?now+Number(header)*1000:Date.parse(header??"");
  const dates=[headerAt,body.retryAt,...(route==="/api/agents/ozon-finance-ads"?[body.report_retry_at]:[]),body.advertising?.retryAt,body.finance?.retryAt,body.auxiliary?.retryAt,body.results?.mapping?.retryAt,body.results?.transit?.retryAt,body.results?.crossdock?.retryAt].map(v=>typeof v==="number"?v:typeof v==="string"?Date.parse(v):NaN).filter(v=>Number.isFinite(v)&&v>now&&v<=8640000000000000);
  const retryAt=dates.length?new Date(Math.max(...dates)).toISOString():null;
  const warning=advertisingBackgroundRoute(route)&&classified.state!=="complete"?null:promotionWarning(route,body.warning_reports,body.report_warning);
  const background=advertisingBackgroundRoute(route)&&request.headers.get("X-Panda-Scheduler-Background")==="1";
  await createAdminClient().from("app_audit_events").insert({
   module:"system",action:"sync_terminal_receipt",result:"success",object_type:"system_route",object_id:route,title:"Завершён запрос Планировщика v8",
   details:{...(route==="/api/agents/wb-finance-ads-cron"&&typeof body.advertising?.archive_pending==="boolean"?
      {wb_archive_pending:body.advertising.archive_pending}:{}),engine_version:8,source:"scheduler",attempt_key:key,target_day:target,state:classified.state,retry_at:retryAt,component:componentResult(body,now,route),...(background?{background:true,daily_invalidated:advertisingDailyInvalidated(route,body,target)}:{}),
    ...(route==="/api/agents/ozon-finance-ads"?{retry_scope:body.retry_scope==="history"?"history":"provider"}:{}),...(warning?{warning}:{})}
  }).abortSignal(AbortSignal.timeout(2500));
 }catch{/* No receipt: the affected lane stays isolated until verified. */}
 return response;
}
