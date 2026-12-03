import {NextRequest,NextResponse} from "next/server";
import {readFile} from "node:fs/promises";
import {createClient} from "@/lib/supabase/server";
import {createAdminClient} from "@/lib/supabase/admin";
import {exclusiveOperation} from "@/lib/server/operation-guard";
import {STAGES,MARKETPLACES,reportDay} from "@/infra/scheduler/status.mjs";
import {STAGE_STATES,QUEUE_STATES,validDay,validTime,shiftDay,journalHealth,priorityWindow,commandRoutes} from "@/app/admin/scheduler/model.mjs";
import {readSchedulerCoverage} from "./coverage";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const ROUTES=STAGES.map(row=>row[1]);
const AUDIT_ROUTES=[...ROUTES,"/api/wb/sync-stocks"];
const canonical=(route:string)=>route==="/api/wb/sync-stocks"?"/api/wb/daily-sync":route;
type RawStage={state?:string;detail?:string;updatedAt?:string;retryAt?:string;attempts?:number};
type RawReport={day?:string;checkedAt?:string;blocked?:boolean;quarantined?:string[];stages?:Record<string,RawStage>};
type Evidence={at:string;day:string;source:string};
async function access(){
  const session=await createClient();
  const {data:{user},error}=await session.auth.getUser();
  if(error||!user)return {status:401,userId:null};
  const profile=await session.rpc("app_get_my_profile");
  const row=Array.isArray(profile.data)?profile.data[0]:profile.data;
  return !profile.error&&row?.has_admin_access===true?{status:200,userId:user.id}:{status:403,userId:null};
}
async function readJournal(day:string,now:Date){
  const configured=!!process.env.PANDA_SCHEDULER_STATUS_FILE;
  let report:RawReport|null=null,code="invalid";
  try{
    const parsed=JSON.parse(await readFile(process.env.PANDA_SCHEDULER_STATUS_FILE??"/var/lib/panda-scheduler/marketplace-status.json","utf8")) as RawReport;
    code=journalHealth(parsed,day,now.getTime(),ROUTES);
    if(parsed&&validDay(parsed.day)&&parsed.stages&&typeof parsed.stages==="object"&&!Array.isArray(parsed.stages))report=parsed;
  }catch(e){
    const reason=(e as NodeJS.ErrnoException)?.code;
    code=reason==="ENOENT"?"missing":reason==="EACCES"||reason==="EPERM"?"permission":e instanceof SyntaxError?"invalid":"unreadable";
  }
  return {report,code,configured};
}
async function readQueue(targetDay:string){
  try{
    const r=await createAdminClient().from("app_audit_events").select("object_id")
      .eq("module","system").eq("action","sync_retry_requested").eq("result","pending")
      .eq("details->>target_day",targetDay).in("object_id",ROUTES).limit(100).abortSignal(AbortSignal.timeout(3000));
    if(r.error)return {ok:false,routes:new Set<string>()};
    // Duplicates are harmless; an unexpectedly full result is not proof of an empty queue.
    if((r.data??[]).length>=100)return {ok:false,routes:new Set<string>()};
    return {ok:true,routes:new Set<string>((r.data??[]).map(x=>String(x.object_id)))};
  }catch{return {ok:false,routes:new Set<string>()};}
}
async function readEvidence(){
  const found:Record<string,Evidence>={};
  try{
    const r=await createAdminClient().from("app_audit_events").select("object_id,action,created_at,details")
      .eq("module","system").eq("result","success").in("object_id",AUDIT_ROUTES)
      .in("action",["sync_verified","sync_terminal_receipt","scheduler_stage_completed"])
      .order("created_at",{ascending:false}).order("id",{ascending:false}).limit(300)
      .abortSignal(AbortSignal.timeout(3000));
    if(r.error)return {ok:false,found};
    for(const row of r.data??[]){
      const details=row.details as Record<string,unknown>|null;
      const route=canonical(String(row.object_id));
      if(!details||!validDay(details.target_day)||!validTime(row.created_at)||
        (row.action==="sync_terminal_receipt"&&details.state!=="complete"))continue;
      if(found[route])continue;
      found[route]={at:row.created_at,day:String(details.target_day),source:details.source==="manual"?"manual":"scheduler"};
    }
    return {ok:true,found};
  }catch{return {ok:false,found};}
}
async function snapshot(includeEvidence=true){
  const now=new Date(),day=reportDay(now),targetDay=shiftDay(day,-1);
  const [journal,queue,evidence]=await Promise.all([
    readJournal(day,now),readQueue(targetDay),includeEvidence?readEvidence():Promise.resolve({ok:false,found:{} as Record<string,Evidence>})
  ]);
  const report=journal.report,currentReport=report?.day===day;
  const online=journal.code==="fresh",checkedAt=validTime(report?.checkedAt)?report!.checkedAt!:null;
  const blocked=report?.blocked===true;
  const quarantined=Array.isArray(report?.quarantined)?report.quarantined.filter(x=>MARKETPLACES.some(m=>m.id===x)):[];
  const queueWindowOpen=priorityWindow(now);
  const groups=MARKETPLACES.map(m=>({
    id:m.id,label:m.id==="wildberries"?"Wildberries":m.label,isolated:quarantined.includes(m.id),
    stages:STAGES.filter(([market])=>market===m.id).map(([,route,label])=>{
      const row=report?.stages?.[route];
      const lastState=row&&STAGE_STATES.includes(row.state??"")?row.state!:"unknown";
      const state=currentReport?lastState:"unknown";
      const attempts=Number.isSafeInteger(row?.attempts)&&Number(row?.attempts)>=0?Number(row?.attempts):null;
      const canQueue=online&&queue.ok&&!blocked&&!quarantined.includes(m.id)&&queueWindowOpen&&QUEUE_STATES.includes(state);
      return {
        route,label,state,lastState,detail:typeof row?.detail==="string"?row.detail.slice(0,500):"",
        updatedAt:validTime(row?.updatedAt)?row!.updatedAt!:null,
        retryAt:currentReport&&validTime(row?.retryAt)?row!.retryAt!:null,
        attempts,queued:queue.routes.has(route),canQueue,
        canRetry:canQueue&&["waiting","failed"].includes(state),
        confirmed:evidence.found[route]??null
      };
    })
  }));
  return {
    day,targetDay,reportDay:report?.day??null,reportTargetDay:report?.day?shiftDay(report.day,-1):null,
    checkedAt,online,currentReport,blocked,quarantined,queueWindowOpen,
    queueAvailable:queue.ok,auditAvailable:evidence.ok,
    journalCode:journal.code,journalConfigured:journal.configured,
    capabilities:{pause:false,resume:false,containerStart:false},
    groups
  };
}
export async function GET(request:NextRequest){
  const a=await access();if(a.status!==200)return json({ok:false},a.status);
  const s=await snapshot();
  const coverage=request.nextUrl.searchParams.get("diagnostics")==="1"?await readSchedulerCoverage(s.targetDay):null;
  return json({ok:true,...s,coverage});
}
export async function POST(request:NextRequest){
  const a=await access();if(a.status!==200)return json({ok:false},a.status);
  if(request.headers.get("sec-fetch-site")==="cross-site")return json({ok:false,error:"Недопустимый источник запроса"},403);
  const body=await request.json().catch(()=>null);
  const action=typeof body?.action==="string"?body.action:"";
  if(action==="pause"||action==="resume"||action==="start_container")
    return json({ok:false,error:"Команда не поддерживается действующим планировщиком. Контейнером управляет сервер."},409);
  if(!["start_all","start_market","start_stage","retry_failed","retry"].includes(action))
    return json({ok:false,error:"Неизвестная команда"},400);
  const selector=action==="start_market"?body.marketplace:body.route;
  if((action==="start_market"&&!MARKETPLACES.some(m=>m.id===selector))||
     (["start_stage","retry"].includes(action)&&!ROUTES.includes(selector)))return json({ok:false,error:"Неизвестный этап или маркетплейс"},400);
  return exclusiveOperation("scheduler-retry-queue",async()=>{
    const s=await snapshot(false);
    if(body.targetDay!==s.targetDay||!s.online||s.blocked||!s.queueWindowOpen||!s.queueAvailable)
      return json({ok:false,error:"Команда недоступна: проверьте связь, дату, очередь и окно восстановления."},409);
    const routes=commandRoutes(s.groups,action,typeof selector==="string"?selector:"");
    if(!routes.length)return json({ok:false,error:"Нет доступных незавершённых этапов для этой команды."},409);
    const db=createAdminClient();
    // Read again under the shared lock used by the existing audit retry endpoint.
    const queued=await db.from("app_audit_events").select("object_id").eq("module","system")
      .eq("action","sync_retry_requested").eq("result","pending").eq("details->>target_day",s.targetDay)
      .in("object_id",routes).limit(100).abortSignal(AbortSignal.timeout(3000));
    if(queued.error||(queued.data??[]).length>=100)return json({ok:false,error:"Не удалось проверить очередь"},503);
    const already=new Set((queued.data??[]).map(x=>String(x.object_id)));
    const remaining=routes.filter(route=>!already.has(route));
    if(remaining.length){
      const result=await db.from("app_audit_events").insert(remaining.map(route=>({
        module:"system",action:"sync_retry_requested",result:"pending",object_type:"system_route",object_id:route,
        actor_id:a.userId,title:"Запрошен приоритетный запуск этапа планировщика",
        details:{target_day:s.targetDay,requested_via:"scheduler_panel",command:action}
      }))).abortSignal(AbortSignal.timeout(5000));
      if(result.error)return json({ok:false,error:"Не удалось поставить этапы в очередь"},503);
    }
    return json({ok:true,queued:remaining.length,already:routes.length-remaining.length,
      message:remaining.length?
        "Добавлено в очередь: "+remaining.length+". Планировщик выполнит доступные этапы по своим правилам; запуск не подтверждён.":
        "Выбранные этапы уже поставлены в очередь."});
  },()=>json({ok:false,error:"Запрос уже обрабатывается"},409));
}
