import "server-only";
import {randomUUID,createHash} from "node:crypto";
import {readFile,mkdir,writeFile,rename,unlink} from "node:fs/promises";
import {dirname,join} from "node:path";
import {advertisingWindowKey,HISTORY_KEY,RECENT_KEY} from "@/lib/wb/advertising-recovery.mjs";
import {createAdminClient} from "@/lib/supabase/admin";
import {diagnosticFacts,diagnosticLabel,safeDiagnosticContext,safeStackFrames} from "@/infra/scheduler/diagnostics.mjs";

type Row={created_at:string;module:string;action:string;result:string;object_type:string;object_id:string;title:string;details:Record<string,unknown>};
type Facts={category:string;providerStatus:number|null;providerPath:string|null;context?:unknown};
const root=globalThis as typeof globalThis & {__pandaDiagnosticQueue?:{tail:Promise<void>;lastPrune:number}};
const q=root.__pandaDiagnosticQueue??={tail:Promise.resolve(),lastPrune:0};
const spool=join(process.cwd(),".next/cache/panda-diagnostics.ndjson");
const dayPattern=/^\d{4}-\d{2}-\d{2}$/;
const safeRoute=(s:string)=>/^\/[a-zA-Z0-9_./[\]-]{1,180}$/.test(s)?s:"/unknown";
const safeMethod=(s:string)=>["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS"].includes(s)?s:"UNKNOWN";
function stackFrames(error:unknown){
  if(!(error instanceof Error)||!error.stack)return [];
  return error.stack.split("\n").slice(1,20).flatMap(line=>{
    const m=line.match(/(?:\.next\/server\/|app\/|lib\/)[a-zA-Z0-9_./[\]-]+:\d+:\d+/);
    return m?[m[0].slice(0,200)]:[];
  });
}
async function serial<T>(work:()=>Promise<T>){
  const before=q.tail;let done!:()=>void;q.tail=new Promise<void>(r=>{done=r});
  await before;try{return await work()}finally{done()}
}
async function pending():Promise<Row[]>{
  try{const raw=await readFile(spool,"utf8");if(raw.length>1024*1024)return [];
    return raw.split("\n").filter(Boolean).slice(-300).map(line=>JSON.parse(line) as Row);
  }catch{return []}
}
async function flush(row?:Row){
  const old=await pending(),all=row?[...old,row]:old;if(!all.length)return;
  try{
    const r=await createAdminClient().from("app_audit_events").insert(all).abortSignal(AbortSignal.timeout(3500));
    if(r.error)throw r.error;
    await unlink(spool).catch(()=>{});
  }catch{
    try{await mkdir(dirname(spool),{recursive:true});const tmp=spool+".tmp";await writeFile(tmp,all.slice(-300).map(x=>JSON.stringify(x)).join("\n")+"\n",{mode:0o600});await rename(tmp,spool)}catch{/* disk unavailable */}
  }
}
export async function flushSystemDiagnostics(){await serial(()=>flush())}
async function append(row:Row){
  await serial(async()=>{
    if(row.action==="system_error"){
      await flush();
      try{
        const db=createAdminClient();
        const latest=await db.from("app_audit_events").select("id,action,details,created_at").eq("module","system").eq("object_id",row.object_id).in("action",["system_error","system_recovered"]).order("created_at",{ascending:false}).limit(1).abortSignal(AbortSignal.timeout(2500)).maybeSingle();
        const details=latest.data?.details as Record<string,unknown>|null;
        if(!latest.error&&latest.data?.action==="system_error"&&details!==null&&details.diagnostic_key===row.details.diagnostic_key&&details?.target_day===row.details.target_day){
          const count=Number(details.occurrences??1);
          const updated=await db.from("app_audit_events").update({created_at:row.created_at,title:row.title,result:row.result,details:{...row.details,first_seen:details.first_seen??latest.data.created_at,last_seen:row.created_at,occurrences:Number.isSafeInteger(count)&&count>0?count+1:2}}).eq("id",latest.data.id).eq("created_at",latest.data.created_at).select("id").abortSignal(AbortSignal.timeout(2500)).maybeSingle();
          if(!updated.error&&updated.data)return;
        }
      }catch{/* Preserve the individual occurrence if aggregation is unavailable. */}
      row.details={...row.details,first_seen:row.created_at,last_seen:row.created_at,occurrences:1};
    }
    await flush(row);
    if(Date.now()-q.lastPrune>86400000){
      q.lastPrune=Date.now();
      // Queue desired state must survive the diagnostic history retention period.
      try{await createAdminClient().from("app_audit_events").delete().eq("module","system").neq("action","scheduler_control_requested").lt("created_at",new Date(Date.now()-90*86400000).toISOString()).abortSignal(AbortSignal.timeout(2000))}catch{}
    }
  });
}
function event(route:string,action:string,result:string,title:string,details:Record<string,unknown>):Row{
  return {created_at:new Date().toISOString(),module:"system",action,result,object_type:"system_route",object_id:safeRoute(route),title,details};
}
export async function recordTechnicalError(route:string,method:string,body:unknown,status:number,source="server",error?:unknown){
  const f=diagnosticFacts(body);await recordFacts(route,method,f,status,source,undefined,undefined,error);
}
export async function recordFacts(route:string,method:string,f:Facts,status:number,source:string,targetDay?:string,retryAt?:string,error?:unknown,schedulerVersion?:unknown){
  const path=safeRoute(route),context=safeDiagnosticContext(f.context);
  let parseReason:Record<string,unknown>|null=path==="/api/agents/yandex-finance-cron"&&f.category==="REPORT_PARSE_FAILED"&&context.diagnostic_step==="finance_parse"?context.parse_reason:null;
  if(path==="/api/agents/yandex-finance-campaigns-cron"&&context.report_day&&context.report_kind&&["REPORT_PARSE_FAILED","REPORT_QUEUE_FAILED"].includes(f.category)){
    try{const r=await createAdminClient().from("yandex_promotion_jobs").select("error").eq("day",context.report_day).eq("kind",context.report_kind).abortSignal(AbortSignal.timeout(2000)).maybeSingle();
      const m=String(r.data?.error??"").match(/^REPORT_PARSE_FAILED (MISSING_COLUMNS|INVALID_NUMBER|MISSING_EXPENSE|NONINTEGER_COUNT|INVALID_ARCHIVE|INVALID_JSON|INVALID_WORKBOOK)(?: FIELD=(expense|views|clicks|carts|orders|revenue))?(?: ROW=(\d{1,8}))?(?: FORMAT=(JSON|XLSX))?$/);
      if(m)parseReason={code:m[1],field:m[2]??null,row:m[3]?Number(m[3]):null,format:m[4]??null,source_file:"lib/yandex/campaign-metrics.ts",source_function:"parsePromotionFile"};
    }catch{}
  }
  let wbReason:Record<string,unknown>|null=null;
  if(path.includes('/wb-finance')&&f.category==='WB_EMPTY_RESPONSE'&&context.report_from&&context.report_to){
    try{const keys=[HISTORY_KEY,RECENT_KEY];
      if(source==="scheduler")keys.unshift(advertisingWindowKey(context.report_from,context.report_to));
      const r=await createAdminClient().from('wb_sync_state').select('sync_key,last_message').in('sync_key',keys).abortSignal(AbortSignal.timeout(2000));
      for(const key of keys){const row=r.data?.find(item=>item.sync_key===key);if(!row)continue;
        const s=JSON.parse(row.last_message??'{}');if(s.from!==context.report_from||s.to!==context.report_to)continue;
        const reason=['EMPTY_BODY','CAMPAIGN_OMITTED','INCOMPLETE_STRUCTURE','BILLED_CAMPAIGN_UNMAPPED'].includes(s.missing_reason)?s.missing_reason:null;
        const count=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:null;
        const amount=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)?n:null;
        wbReason={reason,absent:count(s.missing_absent),malformed:count(s.missing_malformed),excluded:count(s.reconciliation?.excluded),billing_total:amount(s.reconciliation?.billing_total),statistical_total:amount(s.reconciliation?.statistical_total),difference:amount(s.reconciliation?.difference),charged_unmapped:count(s.reconciliation?.charged_unmapped),billing_events:count(s.reconciliation?.billing_events),charged_campaigns:count(s.billing_scope?.charged_campaigns),charged_confirmed:count(s.billing_scope?.charged_confirmed),charged_pending:count(s.billing_scope?.charged_pending),charged_pending_rub:amount(s.billing_scope?.charged_pending_rub),statistical_confirmed_total:amount(s.billing_scope?.statistical_confirmed_total),charged_pending_ids:Array.isArray(s.billing_scope?.charged_pending_ids)?s.billing_scope.charged_pending_ids.filter((id:unknown)=>typeof id==='number'&&Number.isSafeInteger(id)&&id>0).slice(0,50):[]};break;
      }
    }catch{}
  }
  const baseDescription=path==="/api/agents/ozon-finance-ads"&&f.category==="AUTH"&&context.phase==="cooldown"&&f.providerStatus===null?"Сохранённый отказ авторизации Performance; новый запрос не выполнялся":diagnosticLabel(f);
  const componentLabels:Record<string,string>={finance:"Финансы",orders:"Заказы",storage:"Хранение",advertising:"Реклама",mapping:"SKU",transit:"Товары в пути",crossdock:"Кросс-докинг"};
  const parseLocation=path==="/api/agents/yandex-finance-cron"&&parseReason?.sheet?"; лист «"+parseReason.sheet+"»"+(parseReason.column?" "+parseReason.column:"")+(parseReason.row??""):"";
  const description=(context.component?componentLabels[context.component]+": ":"")+baseDescription+(context.diagnostic_step?" ["+context.diagnostic_step+"]":"")+parseLocation;
  const key=createHash("sha256").update(JSON.stringify([path,f.category,f.providerStatus,f.providerPath,context.component,context.diagnostic_step,context.report_day,context.report_kind,context.report_from,context.report_to,source,context.ledger_check?.reason,context.missing_reason,...(path==="/api/agents/yandex-finance-cron"&&parseReason?[parseReason.code,parseReason.sheet,parseReason.column,parseReason.row,parseReason.field]:[])])).digest("hex").slice(0,24);
  await append(event(path,"system_error",["RATE_LIMIT","EMPTY_RESPONSE","WB_EMPTY_RESPONSE","BUSY","REPORT_NOT_READY","REPORT_RECONCILIATION"].includes(f.category)?"warning":"error",description+" · "+path,{
    request_id:randomUUID(),diagnostic_key:key,route:path,source_file:path.startsWith("/api/")?"app"+path+"/route.ts":null,worker_file:path==="/api/agents/ozon-finance-ads"?"app/api/agents/ozon-finance-ads/worker.ts":path==="/api/agents/wb-finance-ads-cron"||path==="/api/agents/wb-finance-cron"&&context.component!=="finance"?"app/api/agents/wb-finance-aux-sync/route.ts":path==="/api/agents/yandex-finance-campaigns-cron"?"app/api/agents/yandex-finance-campaigns/worker.ts":path==="/api/agents/yandex-finance-cron"?"app/api/agents/yandex-finance-sync/route.ts":null,method:safeMethod(method),
    source:["manual","scheduler","server","validation"].includes(source)?source:"server",internal_http:status,provider_http:f.providerStatus,provider_path:f.providerPath,category:f.category,
    target_day:targetDay&&dayPattern.test(targetDay)?targetDay:null,retry_at:retryAt&&Number.isFinite(Date.parse(retryAt))?new Date(retryAt).toISOString():null,retry_at_type:retryAt?"not_before_estimate":null,
    ...context,description,parse_reason:parseReason,wb_reason:wbReason,stack:context.stack.length?context.stack:safeStackFrames(error),version:process.env.PANDA_RELEASE_SHA?.match(/^[0-9a-f]{7,40}$/)?.[0]??null,scheduler_version:typeof schedulerVersion==="string"&&/^[0-9a-f]{7,40}$/.test(schedulerVersion)?schedulerVersion:null
  }));
}
export async function verifiedSync(route:string,targetDay:string):Promise<boolean>{
  try{const r=await createAdminClient().from("app_audit_events").select("id").eq("module","system").eq("action","sync_verified").eq("object_id",route).eq("details->>target_day",targetDay).eq("details->>source","manual").limit(1).abortSignal(AbortSignal.timeout(2500));return !r.error&&Boolean(r.data?.length)}catch{return false}
}
export async function markVerifiedSync(route:string,targetDay:string,source:string){
  if(!dayPattern.test(targetDay))return;
  await append(event(route,"sync_verified","success","Подтверждена синхронизация · "+route,{target_day:targetDay,source:source==="manual"?"manual":"scheduler",request_id:randomUUID()}));
}
export async function recover(route:string){
  try{const r=await createAdminClient().from("app_audit_events").select("action").eq("module","system").eq("object_id",route).in("action",["system_error","system_recovered"]).order("created_at",{ascending:false}).limit(1).abortSignal(AbortSignal.timeout(2500)).maybeSingle();
    if(!r.error&&r.data?.action==="system_error")await append(event(route,"system_recovered","success","Работа восстановлена · "+route,{request_id:randomUUID()}));
  }catch{}
}
export async function observeRoute<T extends Response>(route:string,request:Request|undefined,work:()=>Promise<T>):Promise<T>{
  const method=request?.method??"POST";
  const source=method==="GET"&&request?.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET?"scheduler":"manual";
  try{
    const response=await work();let body:Record<string,unknown>|null=null;
    if(response.headers.get("content-type")?.includes("application/json"))try{body=await response.clone().json()}catch{}
    if(response.status>=500||response.status===429||response.status===409||body?.ok===false||body?.attention_required===true)
      await recordTechnicalError(route,method,body,response.status,source).catch(()=>{});
    else if(response.ok&&body?.ok===true&&body?.skipped!==true)await recover(route);
    return response;
  }catch(error){await recordTechnicalError(route,method,{error:error instanceof Error?error.message:"Unexpected error"},500,source,error).catch(()=>{});throw error}
}

/** A receipt means the authenticated handler returned, not necessarily success. */
export async function markOzonSchedulerReceipt(attemptKey:string,targetDay:string,state:string,retryAt:string|null){
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(attemptKey)||!dayPattern.test(targetDay)||!["complete","failed","waiting"].includes(state))return;
  await append(event("/api/ozon/daily-sync","sync_terminal_receipt","success","Завершён запрос Ozon",{attempt_key:attemptKey,target_day:targetDay,state,retry_at:retryAt}));
}
