import {NextRequest,NextResponse} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {createAdminClient} from "@/lib/supabase/admin";
import {flushSystemDiagnostics} from "@/lib/server/system-diagnostics";
import {exclusiveOperation} from "@/lib/server/operation-guard";
import {STAGES,reportDay} from "@/infra/scheduler/status.mjs";
import {readFile} from "node:fs/promises";
export const runtime="nodejs";
export const dynamic="force-dynamic";
async function access(){
 const session=await createClient();
 const {data:{user},error}=await session.auth.getUser();
 if(error||!user)return {status:401 as const};
 const profile=await session.rpc("app_get_my_profile");
 const row=Array.isArray(profile.data)?profile.data[0]:profile.data;
 if(profile.error||!row?.has_admin_access)return {status:403 as const};
 return {status:200 as const,userId:user.id};
}
export async function GET(){
 const a=await access();if(a.status!==200)return NextResponse.json({ok:false},{status:a.status});
 await flushSystemDiagnostics();
 return NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
}
export async function POST(request:NextRequest){
 const a=await access();if(a.status!==200)return NextResponse.json({ok:false},{status:a.status});
 const body=await request.json().catch(()=>null);
 const id=typeof body?.id==="string"?body.id.match(/^audit:(\d{1,20})$/)?.[1]:null;
 if(!id)return NextResponse.json({ok:false,error:"Неизвестная запись"},{status:400});
 return exclusiveOperation("scheduler-retry-queue",async()=>{
  const db=createAdminClient(),r=await db.from("app_audit_events").select("id,object_id,details,action,module").eq("id",id).eq("module","system").eq("action","system_error").maybeSingle();
  if(r.error||!r.data)return NextResponse.json({ok:false,error:"Запись не найдена"},{status:404});
  const route=r.data.object_id,details=r.data.details as Record<string,unknown>|null;
  const day=reportDay(new Date()),target=new Date(Date.parse(day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
  if(!STAGES.some(row=>row[1]===route)||details?.source!=="scheduler"||details?.target_day!==target)return NextResponse.json({ok:false,error:"Повтор доступен только для текущего задания планировщика"},{status:409});
  try{
   const status=JSON.parse(await readFile(process.env.PANDA_SCHEDULER_STATUS_FILE??"/var/lib/panda-scheduler/marketplace-status.json","utf8"));
   if(status.day!==day||status.blocked||(Array.isArray(status.quarantined)&&status.quarantined.includes(status.stages?.[route]?.marketplace))||!Number.isFinite(Date.parse(status.checkedAt))||Date.now()-Date.parse(status.checkedAt)>420000||!status.stages?.[route])return NextResponse.json({ok:false,error:"Планировщик недоступен или требует проверки"},{status:409});
   if(status.stages[route].state==="complete")return NextResponse.json({ok:false,error:"Этап уже завершён"},{status:409});
  }catch{return NextResponse.json({ok:false,error:"Не удалось подтвердить состояние планировщика"},{status:503});}
  const local=(new Date().getUTCHours()*60+new Date().getUTCMinutes()+420)%1440;
  if(local>=1430)return NextResponse.json({ok:false,error:"Окно восстановления текущего дня закрыто"},{status:409});
  const queued=await db.from("app_audit_events").select("id").eq("module","system").eq("action","sync_retry_requested").eq("result","pending").eq("object_id",route).eq("details->>target_day",target).limit(1).maybeSingle();
  if(queued.error)return NextResponse.json({ok:false,error:"Не удалось проверить очередь"},{status:503});
  if(queued.data)return NextResponse.json({ok:true,message:"Повтор уже поставлен в очередь"});
  const inserted=await db.from("app_audit_events").insert({module:"system",action:"sync_retry_requested",result:"pending",object_type:"system_route",object_id:route,actor_id:a.userId,title:"Запрошен повтор этапа планировщика",details:{target_day:target,source_audit_id:id}});
  if(inserted.error)return NextResponse.json({ok:false,error:"Не удалось поставить повтор в очередь"},{status:503});
  return NextResponse.json({ok:true,message:"Повтор поставлен в очередь. Планировщик выполнит его в разрешённое окно, после снятия ограничений."});
 },()=>NextResponse.json({ok:false,error:"Запрос уже обрабатывается"},{status:409}));
}
