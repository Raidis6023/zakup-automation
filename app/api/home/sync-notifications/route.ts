import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createClient as createSessionClient } from "@/lib/supabase/server";
import { MARKETPLACES, STAGES, reportDay, needsAttention } from "@/infra/scheduler/status.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Stage = {warning?:{reports:number}|null;state:"pending"|"running"|"waiting"|"failed"|"complete";detail?:string;updatedAt?:string|null};
type Report = {engineVersion?:number;isolatedRoutes?:string[];day:string;checkedAt?:string|null;blocked?:boolean;quarantined?:string[];stages:Record<string,Stage>};
const zone="Asia/Krasnoyarsk";
const formatDate=(iso:string)=>new Intl.DateTimeFormat("ru-RU",{timeZone:zone,day:"2-digit",month:"2-digit"}).format(new Date(iso));
const formatTime=(iso:string)=>new Intl.DateTimeFormat("ru-RU",{timeZone:zone,hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(iso));
const safeTime=(value:unknown):value is string=>typeof value==="string"&&Number.isFinite(Date.parse(value));
const isStage=(v:Stage|undefined):v is Stage=>!!v&&["pending","running","waiting","failed","complete"].includes(v.state);

export async function GET(){
 const session=await createSessionClient();
 const {data:verified,error:authError}=await session.auth.getClaims();
 if(authError||!verified?.claims?.sub)return NextResponse.json({ok:false,error:"Требуется авторизация"},{status:401});
 const now=new Date(),day=reportDay(now);
 const localMinute=(now.getUTCHours()*60+now.getUTCMinutes()+420)%1440;
 const currentDay=new Date(now.getTime()+420*60000).toISOString().slice(0,10);
 const overdue=day!==currentDay||localMinute>=480;
 const target=new Date(Date.parse(day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
 let report:Report|null=null;
 const path=process.env.PANDA_SCHEDULER_STATUS_FILE;
 if(path){
  try{
   const parsed=JSON.parse(await readFile(path,"utf8")) as Report;
   if(parsed.day===day&&parsed.stages&&typeof parsed.stages==="object")report=parsed;
  }catch{/* Missing journal is not successful synchronization. */}
 }
 const online=!!report&&safeTime(report.checkedAt)&&now.getTime()-Date.parse(report.checkedAt)<7*60000;
 const notifications=MARKETPLACES.map(mp=>{
  const stages=STAGES.filter(([marketplace])=>marketplace===mp.id).map(([,path,label])=>{
   const r=report?.stages[path];
   return {label,stage:isStage(r)?r:{state:"pending" as const,detail:"",updatedAt:null}};
  });
  const completed=stages.filter(x=>x.stage.state==="complete"),incomplete=stages.filter(x=>x.stage.state!=="complete");
  const errors=incomplete.filter(x=>x.stage.state==="failed");
  const active=incomplete.filter(x=>x.stage.state==="running"&&safeTime(x.stage.updatedAt)&&now.getTime()-Date.parse(x.stage.updatedAt)<7*60000);
  const waiting=incomplete.filter(x=>x.stage.state==="waiting");
  const isolated=report?.engineVersion===8?STAGES.some(([market,route])=>market===mp.id&&report?.isolatedRoutes?.includes(route)):Array.isArray(report?.quarantined)&&report.quarantined.includes(mp.id);
  const green=incomplete.length===0&&!isolated;
  const warned=completed.filter(x=>Number(x.stage.warning?.reports)>0);
  const blocked=!online||!!report?.blocked||isolated;
  const red=!green&&needsAttention({errors:errors.length,blocked:!!report?.blocked||isolated,online,overdue,
   recoveryClosed:localMinute>=1430||day!==currentDay});
  const kind=green?"sync_success":red?"sync_failure":"sync_progress";
  const title=mp.label+(green&&warned.length?" — данные обновлены с предупреждением":green?" — данные обновлены":red?" — обновление не завершено":" — обновление продолжается");
  const labels=(items:typeof stages)=>items.map(x=>x.label+(x.stage.detail?" ("+x.stage.detail+")":"")).join("; ");
  const parts=[`Данные за ${formatDate(target+"T12:00:00Z")}.`];
  if(green)parts.push(warned.length?"Загружено с предупреждением · "+warned.map(x=>x.label).join(", ")+".":"Все этапы успешно завершены.");
  else {
   if(active.length)parts.push("В процессе: "+labels(active)+".");
   if(errors.length)parts.push("Ошибки: "+labels(errors)+".");
   if(waiting.length)parts.push("Ожидание: "+labels(waiting)+".");
   const pending=incomplete.filter(x=>!active.includes(x)&&!errors.includes(x)&&!waiting.includes(x));
   if(pending.length)parts.push("Не завершено: "+labels(pending)+".");
   if(blocked)parts.push(!online?"Нет актуальной связи с планировщиком.":report?.blocked?"Очередь остановлена до проверки предыдущего запроса.":"Отдельная очередь ожидает подтверждения предыдущего запроса; независимые очереди не блокируются.");
   else if(!red&&active.length===0)parts.push("Ожидает очереди или повторной попытки.");
  }
  const description=parts.join(" ");
  const times=stages.map(x=>x.stage.updatedAt).filter(safeTime).sort();
  const at=times.at(-1)??new Date(Date.parse(day+"T00:00:00Z")-175*60000).toISOString();
  // Same card per marketplace/day; a changed result reappears if dismissed.
  // No heartbeat/attempt count in revision: polling does not spam the inbox.
  const revision=createHash("sha256").update(kind+description).digest("hex").slice(0,16);
  return {id:`marketplace-status:${mp.id}:${day}:${revision}`,kind,marketplace:mp.id,marketplaceLabel:mp.label,title,
   completedAt:at,notificationAt:at,dataDate:formatDate(target+"T12:00:00Z"),updateTime:formatTime(at),
   notificationTime:formatTime(at),notificationDisplay:formatTime(at),description,href:mp.href,
   severity:green&&!warned.length?"info":red?"critical":"warning"};
 });
 return NextResponse.json({ok:true,notifications},{headers:{"Cache-Control":"no-store"}});
}
