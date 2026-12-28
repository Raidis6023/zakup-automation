import {sendNotification} from "web-push";
import {allowed} from "./model";
import {identity,present,preferences,visible,validDevice,type Db,type Row} from "./server";

export async function dispatch(db:Db){
 const {VAPID_PRIVATE_KEY:privateKey,VAPID_PUBLIC_KEY:publicKey,VAPID_SUBJECT:subject}=process.env;
 if(!privateKey||!publicKey||!subject)return;
 const vapidDetails={subject,publicKey,privateKey};
 const {data:devices}=await db.from("notification_devices").select("*").throwOnError();
 if(!devices?.length)return;
 const since=new Date(Date.now()-3600000).toISOString();
 const users=[...new Set(devices.map(x=>String(x.user_id)))];
 const {data}=await db.from("personal_notice_feed").select("*").in("recipient_id",users)
  .gte("created_at",since).is("pushed_at",null).is("dismissed_at",null).is("wake_at",null)
  .or("read_at.is.null,kind.in.(success,progress)").order("created_at").limit(100).throwOnError();
 await Promise.all([...new Set(data?.map(r=>String(r.recipient_id)))].map(async user=>{
  const scope=await identity(db,user),prefs=await preferences(db,user);
  const own=devices.filter(x=>x.user_id===user&&validDevice(x.endpoint));
  for(const row of (data??[]) as Row[]){
   if(row.recipient_id!==user)continue;
   const n=present(row);
   let claim=db.from("app_notifications").update({pushed_at:new Date().toISOString()}).eq("recipient_id",user)
     .eq("id",row.id).eq("created_at",row.created_at).is("pushed_at",null).is("dismissed_at",null).is("wake_at",null);
   if(!row.read_at)claim=claim.is("read_at",null);
   if(!(await claim.select("id").maybeSingle().throwOnError()).data)continue;
   if(!visible(row,scope)||!allowed(prefs,n.kind,"desktop",n.urgent))continue;
   // Send only routing identifiers. The worker asks the server again with the current browser session.
   await Promise.all(own.filter(d=>Date.parse(d.subscribed_at)<=Date.parse(n.at)).map(async device=>{
    try{
     await sendNotification(device,JSON.stringify({id:n.id,stamp:n.at}),{vapidDetails,timeout:4500,TTL:900});
    }catch(error){
     const code=(error as {statusCode?:number}).statusCode;
     if(code===404||code===410)await db.from("notification_devices").delete().eq("user_id",user).eq("endpoint",device.endpoint);
     else console.error("Web Push unavailable",code??"timeout");
    }
   }));
  }
 }));
}
