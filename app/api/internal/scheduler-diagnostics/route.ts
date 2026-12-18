import {NextRequest,NextResponse} from "next/server";
import {STAGES,reportDay,promotionWarning,advertisingBackgroundRoute} from "@/infra/scheduler/status.mjs";
import {diagnosticCodes,providerPaths,safeDiagnosticContext} from "@/infra/scheduler/diagnostics.mjs";
import {recordFacts,recover} from "@/lib/server/system-diagnostics";
import {createAdminClient} from "@/lib/supabase/admin";
import {exclusiveOperation} from "@/lib/server/operation-guard";
import {CONTROL_PROTOCOL,CONTROL_ACTION,commandId,controlCommand,readSchedulerCommand} from "@/lib/server/scheduler-commands";
import {classifyLegacyOzonRateLimit,LEGACY_OZON_EVIDENCE_WINDOW_MS,parseSchedulerAttemptKey} from "@/infra/scheduler/reconciliation.mjs";
export const runtime="nodejs";
const authorized=(r:NextRequest)=>!!process.env.CRON_SECRET?.trim()&&r.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET.trim();
const currentTarget=()=>new Date(Date.parse(reportDay(new Date())+"T00:00:00Z")-86400000).toISOString().slice(0,10);
export async function GET(request:NextRequest){
  if(!authorized(request))return NextResponse.json({ok:false},{status:401});
  const db=createAdminClient(),target=currentTarget();
  try{
    const [r,control]=await Promise.all([
      db.from("app_audit_events").select("id,object_id,details").eq("module","system").eq("action","sync_retry_requested").eq("result","pending").eq("details->>target_day",target).in("object_id",STAGES.map(row=>row[1])).order("id",{ascending:true}).limit(50).abortSignal(AbortSignal.timeout(2500)),
      readSchedulerCommand()
    ]);
    if(r.error||!control.ok)return NextResponse.json({ok:false},{status:503});
    return NextResponse.json({ok:true,controlProtocol:CONTROL_PROTOCOL,control:control.command,
      requests:(r.data??[]).filter(x=>commandId(x.id)&&STAGES.some(row=>row[1]===x.object_id)).map(x=>({id:commandId(x.id),route:x.object_id,targetDay:target}))},{headers:{"Cache-Control":"no-store"}});
  }catch{return NextResponse.json({ok:false},{status:503});}
}
export async function POST(request:NextRequest){
  if(!authorized(request))return NextResponse.json({ok:false},{status:401});
  const body=await request.json().catch(()=>null);
  if(body?.action==="ack_control"){
    const id=commandId(body.id);
    if(!id||!controlCommand(body.command))return NextResponse.json({ok:false},{status:400});
    try{
      const r=await createAdminClient().from("app_audit_events").update({result:"success",title:body.command==="pause"?"Планировщик подтвердил паузу очереди":"Планировщик подтвердил продолжение очереди"})
        .eq("id",id).eq("module","system").eq("action",CONTROL_ACTION).eq("object_id","scheduler")
        .eq("details->>command",body.command).in("result",["pending","success"])
        .select("id").abortSignal(AbortSignal.timeout(2500)).maybeSingle();
      return NextResponse.json({ok:!!r.data&&!r.error},{status:r.error?503:r.data?200:409});
    }catch{return NextResponse.json({ok:false},{status:503});}
  }
  if(body?.action==="reconcile_lane"){
    const route=body.route,key=body.attemptKey;
    if(!STAGES.some(row=>row[1]===route)||route==="/api/ozon/daily-sync")return NextResponse.json({ok:false},{status:400});
    const attemptAt=parseSchedulerAttemptKey(key);
    if(attemptAt===null||attemptAt>Date.now())return NextResponse.json({ok:false},{status:400});
    const attempt=new Date(attemptAt),target=new Date(Date.parse(reportDay(attempt)+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    if(body.targetDay!==target)return NextResponse.json({ok:false},{status:400});
    try{
      const r=await createAdminClient().from("app_audit_events").select("details")
        .eq("module","system").eq("action","sync_terminal_receipt").eq("result","success").eq("object_id",route)
        .eq("details->>attempt_key",key).eq("details->>target_day",target).eq("details->>engine_version","8")
        .gte("created_at",attempt.toISOString()).order("created_at",{ascending:false}).limit(2).abortSignal(AbortSignal.timeout(2500));
      if(r.error)return NextResponse.json({ok:false},{status:503});
      const details=r.data?.length===1?r.data[0].details as Record<string,unknown>:null;
      if(!details||typeof details.state!=="string"||!["complete","failed","waiting"].includes(details.state))return NextResponse.json({ok:true,verified:false,state:null});
      const warning=details.warning as {reports?:number}|undefined;
      return NextResponse.json({ok:true,verified:true,state:details.state,retryAt:typeof details.retry_at==="string"?details.retry_at:null,component:details.component??null,
        ...(route==="/api/agents/wb-finance-ads-cron"&&typeof details.wb_archive_pending==="boolean"?
          {wbArchivePending:details.wb_archive_pending}:{}),warning:promotionWarning(route,warning?.reports,warning),...(advertisingBackgroundRoute(route)&&details.background===true?{background:true,daily_invalidated:details.daily_invalidated===true}:{}),
        ...(route==="/api/agents/ozon-finance-ads"?{retry_scope:details.retry_scope==="history"?"history":"provider"}:{})});
    }catch{return NextResponse.json({ok:false},{status:503});}
  }
  if(body?.action==="reconcile_ozon"){
    const route="/api/ozon/daily-sync",key=body.attemptKey;
    if(body.route!==route)return NextResponse.json({ok:false},{status:400});
    const attemptAt=parseSchedulerAttemptKey(key);
    if(attemptAt===null||attemptAt>Date.now())return NextResponse.json({ok:false},{status:400});
    const attempt=new Date(attemptAt);
    const target=new Date(Date.parse(reportDay(attempt)+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    if(body.targetDay!==target)return NextResponse.json({ok:false},{status:400});
    return exclusiveOperation(route,async()=>{
      const db=createAdminClient();
      const receipt=await db.from("app_audit_events").select("details").eq("module","system").eq("action","sync_terminal_receipt").eq("result","success").eq("object_id",route).eq("details->>attempt_key",key).eq("details->>target_day",target).gte("created_at",attempt.toISOString()).order("created_at",{ascending:false}).limit(1).abortSignal(AbortSignal.timeout(2500)).maybeSingle();
      if(receipt.error)return NextResponse.json({ok:false},{status:503});
      const details=receipt.data?.details as Record<string,unknown>|undefined;
      if(details&&typeof details.state==="string"&&["complete","failed","waiting"].includes(details.state))
        return NextResponse.json({ok:true,verified:true,state:details.state,retryAt:typeof details.retry_at==="string"?details.retry_at:null});
      // Older releases did not record terminal receipts. A successful full
      // synchronization after dispatch for this exact date is sufficient evidence.
      const proof=await db.from("app_audit_events").select("id").eq("module","system").eq("action","sync_verified").eq("result","success").eq("object_id",route).eq("details->>target_day",target).gte("created_at",attempt.toISOString()).limit(1).abortSignal(AbortSignal.timeout(2500));
      if(proof.error)return NextResponse.json({ok:false},{status:503});
      if(proof.data?.length)return NextResponse.json({ok:true,verified:true,state:"complete"});

      // Legacy releases lack attempt identifiers on system_error. Accept only
      // one unambiguous scheduler 429 inside this Ozon slot's bounded window.
      const legacy=await db.from("app_audit_events").select("module,object_id,action,result,created_at,details")
        .eq("module","system").eq("object_id",route)
        .gte("created_at",attempt.toISOString())
        .lt("created_at",new Date(attemptAt+LEGACY_OZON_EVIDENCE_WINDOW_MS).toISOString())
        .order("created_at",{ascending:true}).limit(2)
        .abortSignal(AbortSignal.timeout(2500));
      if(legacy.error)return NextResponse.json({ok:false},{status:503});
      const legacyEvidence=classifyLegacyOzonRateLimit(legacy.data??[],key,Date.now());
      if(legacyEvidence)return NextResponse.json({ok:true,verified:true,...legacyEvidence,evidence:"legacy_system_error"});
      return NextResponse.json({ok:true,verified:false,state:null});
    },()=>NextResponse.json({ok:true,verified:false,busy:true}));
  }
  if(body?.action==="claim_retry"){
    const id=commandId(body.id);
    if(!id||body.targetDay!==currentTarget()||!STAGES.some(row=>row[1]===body.route))return NextResponse.json({ok:false},{status:400});
    try{
      const r=await createAdminClient().from("app_audit_events").update({result:"success",title:"Запрос повторного запуска принят планировщиком"}).eq("id",id).eq("module","system").eq("action","sync_retry_requested").eq("result","pending").eq("object_id",body.route).eq("details->>target_day",body.targetDay).select("id").abortSignal(AbortSignal.timeout(2500)).maybeSingle();
      return NextResponse.json({ok:!!r.data&&!r.error},{status:r.error?503:r.data?200:409});
    }catch{return NextResponse.json({ok:false},{status:503});}
  }
  if(!body||!STAGES.some(row=>row[1]===body.route)||!["failed","waiting","complete"].includes(body.state)||!diagnosticCodes.includes(body.category)||!Number.isInteger(body.httpStatus)||body.httpStatus<100||body.httpStatus>599)return NextResponse.json({ok:false},{status:400});
  if(body.state==="complete"){
    // Persist the runner's already classified terminal result. This is not a
    // new execution request and does not change legacy Ozon reconciliation.
    if(body.targetDay===currentTarget()){
      try{
        const warning=promotionWarning(body.route,body.warning?.reports,body.warning);
        await createAdminClient().from("app_audit_events").insert({
          module:"system",action:"scheduler_stage_completed",result:"success",
          object_type:"system_route",object_id:body.route,title:warning?"Этап планировщика завершён с предупреждением":"Этап планировщика завершён",
          details:{target_day:body.targetDay,source:"scheduler",...(warning?{warning}:{})}
        }).abortSignal(AbortSignal.timeout(2000));
      }catch{/* The runner's file remains the authoritative state. */}
    }
    await recover(body.route);
    if(body.targetDay===currentTarget())await createAdminClient().from("app_audit_events").update({result:"success",title:"Этап завершён, дополнительный повтор не нужен"}).eq("module","system").eq("action","sync_retry_requested").eq("result","pending").eq("object_id",body.route).eq("details->>target_day",body.targetDay);
  }
  else await recordFacts(body.route,"GET",{category:body.category,providerStatus:Number.isInteger(body.providerStatus)&&body.providerStatus>=100&&body.providerStatus<=599?body.providerStatus:null,providerPath:providerPaths.includes(body.providerPath)?body.providerPath:null,context:safeDiagnosticContext(body.context)},body.httpStatus,"scheduler",typeof body.targetDay==="string"?body.targetDay:undefined,typeof body.retryAt==="string"?body.retryAt:undefined,undefined,body.schedulerVersion);
  return NextResponse.json({ok:true});
}
