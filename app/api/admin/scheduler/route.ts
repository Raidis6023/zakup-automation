import {NextRequest,NextResponse} from "next/server";
import {readFile} from "node:fs/promises";
import {createClient} from "@/lib/supabase/server";
import {createAdminClient} from "@/lib/supabase/admin";
import {exclusiveOperation} from "@/lib/server/operation-guard";
import {CONTROL_PROTOCOL,CONTROL_ACTION,commandId,controlCommand,readSchedulerCommand} from "@/lib/server/scheduler-commands";
import {STAGES,MARKETPLACES,reportDay,promotionWarning} from "@/infra/scheduler/status.mjs";
import {STAGE_STATES,QUEUE_STATES,validDay,validTime,shiftDay,journalHealth,priorityWindow,queueAcceptanceWindow,commandRoutes} from "@/app/admin/scheduler/model.mjs";
import {workerLane,LANES,ozonAdSlot} from "@/infra/scheduler/schedule.mjs";
import {recoveryInterval} from "@/infra/scheduler/status.mjs";
import {readSchedulerCoverage} from "./coverage";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const ROUTES=STAGES.map(row=>row[1]);
const AUDIT_ROUTES=[...ROUTES,"/api/wb/sync-stocks"];
const canonical=(route:string)=>route==="/api/wb/sync-stocks"?"/api/wb/daily-sync":route;
type Warning=NonNullable<ReturnType<typeof promotionWarning>>;
type RawStage={adProgressAt?:string;adObservedAt?:string;retryPolicy?:{nextAt?:string;deferred?:boolean;unchanged?:number;lastProgressAt?:string};warning?:Warning;state?:string;detail?:string;updatedAt?:string;retryAt?:string;attempts?:number};
type ControlStatus={protocol:number;paused:boolean;lastCommandId:string|null;lastCommandAction:string|null;lastCommandAppliedAt:string|null;checkedAt:string|null;available:boolean};
type RawReport={engineVersion?:number;quarantinedLanes?:string[];isolatedRoutes?:string[];day?:string;checkedAt?:string;blocked?:boolean;quarantined?:string[];stages?:Record<string,RawStage>;control?:Partial<ControlStatus>};
type Evidence={at:string;day:string;source:string;warning:Warning|null};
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
      const rawWarning=details.warning as Partial<Warning>|undefined;
      found[route]={at:row.created_at,day:String(details.target_day),source:details.source==="manual"?"manual":"scheduler",
        warning:["scheduler_stage_completed","sync_terminal_receipt"].includes(row.action)?promotionWarning(route,rawWarning?.reports,rawWarning):null};
    }
    return {ok:true,found};
  }catch{return {ok:false,found};}
}
async function snapshot(includeEvidence=true){
  const now=new Date(),day=reportDay(now),targetDay=shiftDay(day,-1);
  const [journal,queue,evidence,commands]=await Promise.all([
    readJournal(day,now),readQueue(targetDay),includeEvidence?readEvidence():Promise.resolve({ok:false,found:{} as Record<string,Evidence>}),readSchedulerCommand()
  ]);
  const report=journal.report,currentReport=report?.day===day;
  const online=journal.code==="fresh",checkedAt=validTime(report?.checkedAt)?report!.checkedAt!:null;
  const blocked=report?.blocked===true;
  const quarantined=Array.isArray(report?.quarantined)?report.quarantined.filter(x=>MARKETPLACES.some(m=>m.id===x)):[];
  const engineVersion=report?.engineVersion===8?8:2;
  const isolatedRoutes=engineVersion===8&&Array.isArray(report?.isolatedRoutes)?report.isolatedRoutes.filter(x=>ROUTES.includes(x)):[];
  const quarantinedLanes=engineVersion===8&&Array.isArray(report?.quarantinedLanes)?report.quarantinedLanes.filter(x=>LANES.includes(x)):[];
  const queueWindowOpen=priorityWindow(now);
  const queueAccepting=queueAcceptanceWindow(now);
  const rawControl=report?.control;
  const control:ControlStatus|null=rawControl?.protocol===CONTROL_PROTOCOL&&typeof rawControl.paused==="boolean"?{
    protocol:CONTROL_PROTOCOL,paused:rawControl.paused,
    lastCommandId:commandId(rawControl.lastCommandId),
    lastCommandAction:controlCommand(rawControl.lastCommandAction)?rawControl.lastCommandAction:null,
    lastCommandAppliedAt:validTime(rawControl.lastCommandAppliedAt)?rawControl.lastCommandAppliedAt!:null,
    checkedAt:validTime(rawControl.checkedAt)?rawControl.checkedAt!:null,
    available:rawControl.available===true&&validTime(rawControl.checkedAt)&&now.getTime()-Date.parse(rawControl.checkedAt!)>=0&&now.getTime()-Date.parse(rawControl.checkedAt!)<45000
  }:null;
  const controlReady=online&&control!==null,queueAvailable=queue.ok&&commands.ok;
  const appliedId=control?.lastCommandId;
  const pendingControl=commands.command&&(!appliedId||BigInt(commands.command.id)>BigInt(appliedId))?commands.command:null;
  const groups=MARKETPLACES.map(m=>({
    id:m.id,label:m.id==="wildberries"?"Wildberries":m.label,isolated:engineVersion===8?STAGES.filter(([market])=>market===m.id).every(([,route])=>isolatedRoutes.includes(route)):quarantined.includes(m.id),
    stages:STAGES.filter(([market])=>market===m.id).map(([,route,label])=>{
      const row=report?.stages?.[route];
      const deadline=currentReport?[row?.retryAt,row?.retryPolicy?.nextAt].filter((v):v is string=>validTime(v)).sort().at(-1)??null:null;
      const lastState=row&&STAGE_STATES.includes(row.state??"")?row.state!:"unknown";
      const state=currentReport?lastState:"unknown";
      const attempts=Number.isSafeInteger(row?.attempts)&&Number(row?.attempts)>=0?Number(row?.attempts):null;
      const isolated=engineVersion===8?isolatedRoutes.includes(route):quarantined.includes(m.id);
      const canQueue=controlReady&&queueAvailable&&!blocked&&!isolated&&queueAccepting&&QUEUE_STATES.includes(state);
      return {
        route,label,lane:workerLane(route),isolated,state,lastState,warning:promotionWarning(route,row?.warning?.reports,row?.warning),detail:typeof row?.detail==="string"?row.detail.slice(0,500):"",
        adProgressAt:currentReport&&validTime(row?.adProgressAt)?row?.adProgressAt:null,
        adObservedAt:currentReport&&validTime(row?.adObservedAt)?row?.adObservedAt:null,
        updatedAt:validTime(row?.updatedAt)?row!.updatedAt!:null,
        retryAt:route==="/api/agents/ozon-finance-ads"&&deadline?ozonAdSlot(deadline):deadline,
        deferred:currentReport&&row?.retryPolicy?.deferred===true&&validTime(row.retryPolicy.nextAt)&&Date.parse(row.retryPolicy.nextAt!)>now.getTime(),
        recoveryIntervalMs:recoveryInterval(route,row,now.getTime()),
        attempts,queued:queue.routes.has(route),canQueue,
        canRetry:canQueue&&["waiting","failed"].includes(state),
        confirmed:evidence.found[route]??null
      };
    })
  }));
  return {
    day,targetDay,reportDay:report?.day??null,reportTargetDay:report?.day?shiftDay(report.day,-1):null,
    checkedAt,online,currentReport,blocked,quarantined,engineVersion,quarantinedLanes,isolatedRoutes,queueWindowOpen,queueAccepting,
    queueAvailable,auditAvailable:evidence.ok,
    journalCode:journal.code,journalConfigured:journal.configured,
    control,controlReady,paused:control?.paused??false,pendingControl,
    capabilities:{pause:controlReady&&queueAvailable,resume:controlReady&&queueAvailable,start:controlReady&&queueAvailable,containerStart:false},
    groups
  };
}
export async function GET(request:NextRequest){
  const a=await access();if(a.status!==200)return json({ok:false},a.status);
  if(request.nextUrl.searchParams.get("ozonMoney")==="1"){
    try{
      const {previewDailyMoney}=await import("../../agents/ozon-finance-ads/worker");
      return json({ok:true,money:await previewDailyMoney(shiftDay(reportDay(new Date()),-1))});
    }catch{return json({ok:false},503);}
  }
  if(request.nextUrl.searchParams.get("ozonSelection")==="1"){
    try{
      const {previewOzonSelection}=await import("../../agents/ozon-finance-ads/worker");
      const selection=await previewOzonSelection(shiftDay(reportDay(new Date()),-1));
      return json({ok:true,selection});
    }catch{return json({ok:false},503);}
  }
  const s=await snapshot();
  const coverage=request.nextUrl.searchParams.get("diagnostics")==="1"?await readSchedulerCoverage(s.targetDay):null;
  const advertising=coverage?await import('./advertising').then(m=>m.advertisingHealth(s.targetDay)).catch(()=>null):null;
 return json({ok:true,...s,coverage,advertising});
}
export async function POST(request:NextRequest){
  const a=await access();if(a.status!==200)return json({ok:false},a.status);
  if(request.headers.get("sec-fetch-site")==="cross-site")return json({ok:false,error:"Недопустимый источник запроса"},403);
  if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return json({ok:false,error:"Ожидается JSON-команда"},415);
  const body=await request.json().catch(()=>null);
  const action=typeof body?.action==="string"?body.action:"";
  if(action==="ozon_expense_rebuild"){
    if(!a.userId||request.headers.get("sec-fetch-site")!=="same-origin")return json({ok:false},403);
    const day=shiftDay(reportDay(new Date()),-1);
    if(body.day!==day||typeof body.fingerprint!=="string"||!/^[0-9a-f]{64}$/.test(body.fingerprint))
      return json({ok:false,error:"Запросите свежий отбор за вчера."},400);
    try{
      const {rebuildOzonQueue}=await import("../../agents/ozon-finance-ads/worker");
      const result=await rebuildOzonQueue(day,a.userId,body.fingerprint);
      return json(result,result.ok?200:409);
    }catch{return json({ok:false,error:"Пересборка не подтверждена. Обновите состояние очереди перед повтором."},503);}
  }
  if(action==="ym_cancellations"){
    if(request.headers.get("sec-fetch-site")!=="same-origin")return json({ok:false},403);
    const {reconcileHistory}=await import("./yandex-history");
    return reconcileHistory(body);
  }
  if(!["start_all","start_market","start_stage","retry_failed","retry","pause","resume"].includes(action))
    return json({ok:false,error:"Неизвестная команда"},400);
  const selector=action==="start_market"?body.marketplace:body.route;
  if((action==="start_market"&&!MARKETPLACES.some(m=>m.id===selector))||
     (["start_stage","retry"].includes(action)&&!ROUTES.includes(selector)))return json({ok:false,error:"Неизвестный этап или маркетплейс"},400);
  return exclusiveOperation("scheduler-retry-queue",async()=>{
    try{
    const s=await snapshot(false);
    if(!s.online)return json({ok:false,error:"Нет связи с Планировщиком. Проверьте его состояние в диагностике."},409);
    if(!s.controlReady)return json({ok:false,error:"Запущена прежняя версия Планировщика. Требуется развёртывание нового образа."},409);
    if(!s.queueAvailable)return json({ok:false,error:"Не удалось проверить сохранённые команды. Повторите после восстановления связи."},503);
    const stateOnly=action==="pause"||action==="resume";
    if(!stateOnly&&(body.targetDay!==s.targetDay||s.blocked))
      return json({ok:false,error:body.targetDay!==s.targetDay?"Цикл изменился. Обновите состояние и повторите команду.":"Очередь ожидает проверки незавершённого запроса. Запуск не снимает эту блокировку."},409);
    const routes=stateOnly?[]:commandRoutes(s.groups,action,typeof selector==="string"?selector:"");
    if(!stateOnly&&!routes.length&&!(action==="start_all"&&s.paused))
      return json({ok:false,error:s.queueAccepting?"Нет доступных незавершённых этапов для этой команды.":"Приём задач текущего цикла закрыт. Следующий цикл начинается в 04:05 по Красноярску."},409);
    const db=createAdminClient();
    // snapshot and insertion share the same lock as the existing audit retry endpoint.
    const already=new Set(s.groups.flatMap(group=>group.stages.filter(stage=>stage.queued).map(stage=>stage.route)));
    const remaining=routes.filter(route=>!already.has(route));
    const rows:Record<string,unknown>[]=remaining.map(route=>({
        module:"system",action:"sync_retry_requested",result:"pending",object_type:"system_route",object_id:route,
        actor_id:a.userId,title:"Запрошен приоритетный запуск этапа планировщика",
        details:{target_day:s.targetDay,requested_via:"scheduler_panel",command:action}
    }));
    let controlCommandId:string|null=null;
    if(controlCommand(action)){
      if(s.pendingControl?.action===action)controlCommandId=s.pendingControl.id;
      else rows.push({
        module:"system",action:CONTROL_ACTION,result:"pending",object_type:"scheduler",object_id:"scheduler",
        actor_id:a.userId,title:action==="pause"?"Запрошена пауза очереди планировщика":"Запрошено продолжение очереди планировщика",
        details:{command:action,requested_via:"scheduler_panel",target_day:s.targetDay,protocol:CONTROL_PROTOCOL}
      });
    }
    if(rows.length){
      // One INSERT keeps start_all's queued stages and desired running state atomic.
      const result=await db.from("app_audit_events").insert(rows).select("id,action").abortSignal(AbortSignal.timeout(5000));
      if(result.error)return json({ok:false,error:"Не удалось сохранить команду. Обновите состояние перед повтором."},503);
      const saved=result.data?.find(row=>row.action===CONTROL_ACTION);
      if(saved)controlCommandId=commandId(saved.id);
    }
    return json({ok:true,queued:remaining.length,already:routes.length-remaining.length,
      controlCommandId,message:action==="pause"?
        "Команда паузы сохранена. Планировщик подтвердит её; начатая задача завершится штатно.":
        action==="resume"?"Команда продолжения сохранена. Ожидается подтверждение Планировщика.":
        action==="start_all"?"Запуск Планировщика запрошен. Новых этапов в очереди: "+remaining.length+". Ожидается подтверждение.":
        remaining.length?"Добавлено в очередь: "+remaining.length+". "+(s.paused?"Очередь на паузе: нажмите «Продолжить очередь».":"Планировщик выполнит этапы в разрешённое окно с учётом ограничений площадок."):
        "Выбранные этапы уже поставлены в очередь."});
    }catch{return json({ok:false,error:"Не удалось сохранить команду. Обновите состояние перед повтором."},503);}
  },()=>json({ok:false,error:"Запрос уже обрабатывается"},409));
}
