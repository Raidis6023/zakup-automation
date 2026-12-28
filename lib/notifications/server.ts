import { createAdminClient } from "@/lib/supabase/admin";
import {scopeFor,level,type Scope} from "@/lib/workspace/policy";
import {defaults,events,type Notice,type Kind,type Prefs,type Channel,selected,chat} from "./model";
import {eligible,eventKind} from "./access";
export const columns="user_id,system_role,category_marketplace,admin_level,is_blocked,permissions";
export type Db=ReturnType<typeof createAdminClient>;
export async function identity(db:Db,user:string){
 const {data,error}=await db.from("work_role_access").select(columns).eq("user_id",user).maybeSingle();
 if(error)throw error;
 return scopeFor(data);
}
export type Row={recipient_id:string;id:string;kind:string;category:string;href:string;title:string;body:string;created_at:string;read_at:string|null;dismissed_at:string|null;wake_at:string|null;requires_action:boolean;severity:string;market:string;person:string;dedupe_key:string;avatar_path:string|null};
export function visible(row:Row,s:Scope){
 if((row.kind==="access_request"||row.category==="sync"||row.href.startsWith("/admin/"))&&!s.admin)return false;
 return eligible(s,eventKind(row.kind,row.category),row.market);
}
export function present(r:Row,scope?:Scope):Notice{
 const kind=eventKind(r.kind,r.category);
 const finance=r.category==="finance"&&scope&&r.market;
 const href=finance&&["duplicate","profit","recalculated"].includes(kind)?
  (level(scope,"management")?"/manager":"/"+(r.market==="yandex_market"?"yandex-market":r.market)+"/financier"):
  finance&&kind==="cost"&&scope.role==="ved"?"/ved/registry":r.href;
 return {id:r.id,kind,title:r.title,body:r.body,href:/^\/(?![\/\\])/.test(href)?href:"/",at:r.created_at,unread:!r.read_at&&!r.dismissed_at&&!r.wake_at,
 archive:!!r.dismissed_at,wake:r.wake_at,action:r.requires_action,urgent:r.severity==="critical",market:r.market||"",person:r.person||"",
 request:r.kind==="access_request"&&r.requires_action?r.dedupe_key.slice(15):undefined};
}
export function validate(p:Prefs):Prefs{
 const bool=(v:boolean)=>{if(typeof v!=="boolean")throw Error();return v};
 const channels={...defaults.channels},rules:Prefs["rules"]={};
 for(const c of Object.keys(channels) as Channel[]){
  channels[c]=bool(p.channels[c]);
  for(const k of Object.keys(events) as Kind[]){
   const opt=p.rules[k]?.[c];
   if(opt!==undefined)(rules[k]??={})[c]=bool(opt);
  }
 }
 if(!Array.isArray(p.days)||p.days.length>7||!p.days.every(d=>Number.isInteger(d)&&d>=0&&d<=6)||
 !Number.isInteger(p.volume)||p.volume<0||p.volume>100||typeof p.pause!=="string"||p.pause.length>40||
 p.pause&&p.pause!=="always"&&!Number.isFinite(Date.parse(p.pause))||
 ![p.start,p.end].every(v=>typeof v==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v))||
 typeof p.zone!=="string"||!p.zone||p.zone.length>60)throw Error();
 new Intl.DateTimeFormat("ru",{timeZone:p.zone});
 return {channels,rules,days:p.days,volume:p.volume,preview:bool(p.preview),badges:bool(p.badges),scheduled:bool(p.scheduled),pause:p.pause,start:p.start,end:p.end,zone:p.zone,critical:bool(p.critical)};
}
export async function preferences(db:Db,user:string):Promise<Prefs>{
 const {data,error}=await db.from("notification_preferences").select("settings").eq("user_id",user).maybeSingle();
 if(error)throw error;
 return data?.settings?validate(data.settings):defaults;
}
export async function rows(db:Db,user:string,scope:Scope,prefs:Prefs,all=false,since=""){
 const result:Row[]=[],alerts:Notice[]=[];
 for(let i=0;;i+=500){
  let q=db.from("personal_notice_feed").select("*").eq("recipient_id",user).not("kind","in","(direct,group)")
   .order("created_at",{ascending:false}).order("id").range(i,i+499);
  if(!all){
   q=q.is("dismissed_at",null);
   q=q.or("read_at.is.null,requires_action.eq.true,created_at.gte."+new Date(Date.now()-86400000).toISOString());
  }
  const {data,error}=await q;
  if(error)throw error;
  for(const row of data as Row[]){
   const k=eventKind(row.kind,row.category);
   if(!visible(row,scope)||chat(k))continue;
   if(since&&!row.dismissed_at&&!row.wake_at&&(!row.read_at||k==="success"||k==="progress")&&Date.parse(row.created_at)>Date.parse(since)&&alerts.length<10)alerts.push(present(row,scope));
   if(row.requires_action||selected(prefs,k,"panel")||row.dismissed_at)result.push(row);
  }
  if(data.length<500)return {result,alerts};
 }
}
export function validDevice(endpoint:string){
 try{
 const u=new URL(endpoint);
 return endpoint.length<=2048&&u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&!u.hash&&
 (["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(u.hostname)||u.hostname.endsWith(".notify.windows.com"));
 }catch{return false}
}
