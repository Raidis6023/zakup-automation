import {createClient} from "@/lib/supabase/server";
import {createAdminClient} from "@/lib/supabase/admin";
import {allowed,events,type Kind} from "@/lib/notifications/model";
import {eligible} from "@/lib/notifications/access";
import {visible,identity,preferences,present,rows,validate,validDevice} from "@/lib/notifications/server";

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const fail=(code=400)=>reply({ok:false},code);
async function handle(req:Request){
 const {data,error}=await (await createClient()).auth.getClaims();
 const user=data?.claims?.sub;
 if(error||!user)return fail(401);
 const db=createAdminClient(),scope=await identity(db,user);
 if(!scope.role&&!scope.admin)return fail(403);
 const at=new Date().toISOString();
 const key=process.env.VAPID_PRIVATE_KEY&&process.env.VAPID_SUBJECT?process.env.VAPID_PUBLIC_KEY||"":"";
 if(req.method==="GET"){
  const prefs=await preferences(db,user),params=new URL(req.url).searchParams;
  const kinds=(Object.keys(events) as Kind[]).filter(k=>eligible(scope,k));
  if(params.has("push")){
   const {data:r}=await db.from("personal_notice_feed").select("*").eq("recipient_id",user).eq("id",params.get("push")).maybeSingle();
   if(!r||!visible(r,scope)||r.dismissed_at||r.wake_at||r.read_at&&!["success","progress"].includes(r.kind))return fail(404);
   const n=present(r,scope);
   if(!allowed(prefs,n.kind,"desktop",n.urgent))return fail(404);
   return reply({at:n.at,title:prefs.preview?n.title:"ПАНДА",body:prefs.preview?n.body:"Новое уведомление",href:n.href,silent:!allowed(prefs,n.kind,"sound",n.urgent)});
  }
  const result={user,kinds,prefs,key,at};
  if(params.has("settings"))return reply(result);
  const {result:items,alerts}=await rows(db,user,scope,prefs,params.has("full"),params.get("since")||"");
  const count=items.filter(x=>!x.read_at&&!x.dismissed_at&&!x.wake_at).length;
  const page=params.has("full")?items:items.filter((r,i)=>i<40||r.requires_action);
  return reply({...result,alerts,count,more:page.length<items.length,items:page.map(r=>present(r,scope))});
 }
 if(!req.headers.get("content-type")?.startsWith("application/json")||req.headers.get("sec-fetch-site")==="cross-site")return fail(403);
 const input=await req.json().catch(()=>null);
 if(input?.user!==user)return fail(403);
 const {op,id,stamp,device}=input;
 if(op==="save"){
  let settings;
  try{settings=validate(input.prefs)}catch{return fail()}
  await db.from("notification_preferences").upsert({user_id:user,settings,updated_at:at}).throwOnError();
 }else if(op==="subscribe"||op==="unsubscribe"){
  if(typeof device?.endpoint!=="string"||!validDevice(device.endpoint))return fail();
  const endpoint=device.endpoint;
  if(op==="unsubscribe")await db.from("notification_devices").delete().eq("user_id",user).eq("endpoint",endpoint).throwOnError();
  else{
   const {auth,p256dh}=device.keys??{};
   if(!key||!/^[-_a-zA-Z0-9]{22}$/.test(auth)||!/^[-_a-zA-Z0-9]{87}$/.test(p256dh))return fail();
   const {data:old}=await db.from("notification_devices").select("user_id").eq("endpoint",endpoint).maybeSingle().throwOnError();
   if(old&&old.user_id!==user)return fail(409);
   if(!old)await db.from("notification_devices").insert({user_id:user,endpoint,keys:{auth,p256dh}}).throwOnError();
  }
 }else{
  if(typeof stamp!=="string"||!Number.isFinite(Date.parse(stamp)))return fail();
  const update=op==="read"||op==="all"?{read_at:at}:op==="archive"?{dismissed_at:at,read_at:at,wake_at:null}:
   op==="restore"?{dismissed_at:null}:op==="wake"?{wake_at:null,read_at:null,created_at:at,pushed_at:at}:
   op==="snooze"&&[15,60,180,1440].includes(input.minutes)?{wake_at:new Date(Date.now()+input.minutes*60000).toISOString(),read_at:at}:null;
  if(!update)return fail();
  if(op==="all"){
   const ids=(await rows(db,user,scope,await preferences(db,user))).result.filter(n=>!n.read_at&&!n.wake_at).map(n=>n.id);
   for(let i=0;i<ids.length;i+=100)
    await db.from("app_notifications").update(update).eq("recipient_id",user).in("id",ids.slice(i,i+100)).lte("created_at",stamp<at?stamp:at).throwOnError();
  }else{
   if(typeof id!=="string"||!/^[-a-f0-9]{36}$/i.test(id))return fail();
   let q=db.from("app_notifications").update(update).eq("recipient_id",user).eq("id",id).eq("created_at",stamp);
   if(op==="archive"||op==="snooze")q=q.eq("requires_action",false);
   if(op==="wake")q=q.not("wake_at","is",null);
   const {data:changed}=await q.select("id").maybeSingle().throwOnError();
   if(!changed)return fail(409);
  }
 }
 return reply({ok:true});
}
export async function GET(req:Request){try{return await handle(req)}catch{return fail(503)}}
export const POST=GET;
