import {NextRequest,NextResponse} from "next/server";
import {readFile} from "node:fs/promises";
import {createClient} from "@/lib/supabase/server";
import {createAdminClient} from "@/lib/supabase/admin";
import {exclusiveOperation} from "@/lib/server/operation-guard";
import {STAGES,MARKETPLACES,reportDay} from "@/infra/scheduler/status.mjs";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function access(){
  const session=await createClient();
  const {data:{user},error}=await session.auth.getUser();
  if(error||!user)return {status:401,userId:null};
  const profile=await session.rpc("app_get_my_profile");
  const row=Array.isArray(profile.data)?profile.data[0]:profile.data;
  return !profile.error&&row?.has_admin_access?{status:200,userId:user.id}:{status:403,userId:null};
}
type RawStage={state?:string;detail?:string;updatedAt?:string;retryAt?:string;attempts?:number};
type RawReport={day?:string;checkedAt?:string;blocked?:boolean;quarantined?:string[];stages?:Record<string,RawStage>};
const validTime=(v:unknown):v is string=>typeof v==="string"&&Number.isFinite(Date.parse(v));
async function snapshot(){
  const now=new Date(),day=reportDay(now);
  let report:RawReport|null=null;
  try{
    const parsed=JSON.parse(await readFile(process.env.PANDA_SCHEDULER_STATUS_FILE??"/var/lib/panda-scheduler/marketplace-status.json","utf8")) as RawReport;
    if(parsed.day===day&&parsed.stages&&typeof parsed.stages==="object")report=parsed;
  }catch{/* Never report a missing journal as successful. */}
  const checkedAt=validTime(report?.checkedAt)?report.checkedAt:null;
  const age=checkedAt?now.getTime()-Date.parse(checkedAt):Infinity;
  const online=age>=0&&age<420000;
  const blocked=report?.blocked===true;
  const quarantined=Array.isArray(report?.quarantined)?report.quarantined.filter(x=>MARKETPLACES.some(m=>m.id===x)):[];
  const targetDay=new Date(Date.parse(day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
  const local=(now.getUTCHours()*60+now.getUTCMinutes()+420)%1440;
  const recoveryOpen=local<1430;
  const groups=MARKETPLACES.map(m=>({id:m.id,label:m.id==="wildberries"?"Wildberries":m.label,isolated:quarantined.includes(m.id),stages:STAGES.filter(([market])=>market===m.id).map(([,route,label])=>{
    const row=report?.stages?.[route];
    const state=row&&["pending","running","waiting","failed","complete"].includes(row.state??"")?row.state!:"unknown";
    return {route,label,state,detail:typeof row?.detail==="string"?row.detail.slice(0,500):"",updatedAt:validTime(row?.updatedAt)?row.updatedAt:null,retryAt:validTime(row?.retryAt)?row.retryAt:null,attempts:Number.isSafeInteger(row?.attempts)?row?.attempts??0:0,canRetry:online&&!blocked&&!quarantined.includes(m.id)&&recoveryOpen&&["waiting","failed"].includes(state)};
  })}));
  return {day,targetDay,checkedAt,online,blocked,quarantined,recoveryOpen,groups};
}
export async function GET(){
  const a=await access();if(a.status!==200)return json({ok:false},a.status);
  return json({ok:true,...await snapshot()});
}
export async function POST(request:NextRequest){
  const a=await access();if(a.status!==200)return json({ok:false},a.status);
  const body=await request.json().catch(()=>null);
  if(body?.action!=="retry"||typeof body.route!=="string"||!STAGES.some(row=>row[1]===body.route))return json({ok:false,error:"Неизвестный этап"},400);
  return exclusiveOperation("scheduler-retry-queue",async()=>{
    const s=await snapshot(),stage=s.groups.flatMap(g=>g.stages).find(x=>x.route===body.route);
    if(!stage?.canRetry||body.targetDay!==s.targetDay)return json({ok:false,error:"Повтор недоступен: проверьте состояние очереди и дату"},409);
    const db=createAdminClient();
    const queued=await db.from("app_audit_events").select("id").eq("module","system").eq("action","sync_retry_requested").eq("result","pending").eq("object_id",body.route).eq("details->>target_day",s.targetDay).limit(1).maybeSingle();
    if(queued.error)return json({ok:false,error:"Не удалось проверить очередь"},503);
    if(queued.data)return json({ok:true,message:"Повтор уже поставлен в очередь"});
    const result=await db.from("app_audit_events").insert({module:"system",action:"sync_retry_requested",result:"pending",object_type:"system_route",object_id:body.route,actor_id:a.userId,title:"Запрошен повтор этапа планировщика",details:{target_day:s.targetDay}});
    if(result.error)return json({ok:false,error:"Не удалось поставить повтор в очередь"},503);
    return json({ok:true,message:"Повтор поставлен в очередь с учётом расписания и лимитов"});
  },()=>json({ok:false,error:"Запрос уже обрабатывается"},409));
}
