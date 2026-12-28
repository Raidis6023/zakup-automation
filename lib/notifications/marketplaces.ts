import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { MARKETPLACES, STAGES, reportDay, needsAttention } from "@/infra/scheduler/status.mjs";

type Stage = {warning?:{reports:number}|null;state:"pending"|"running"|"waiting"|"failed"|"complete";detail?:string;updatedAt?:string|null};
type Report = {engineVersion?:number;isolatedRoutes?:string[];day:string;checkedAt?:string|null;blocked?:boolean;quarantined?:string[];stages:Record<string,Stage>};
const zone="Asia/Krasnoyarsk";
const formatDate=(iso:string)=>new Intl.DateTimeFormat("ru-RU",{timeZone:zone,day:"2-digit",month:"2-digit"}).format(new Date(iso));
const formatTime=(iso:string)=>new Intl.DateTimeFormat("ru-RU",{timeZone:zone,hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(iso));
const safeTime=(value:unknown):value is string=>typeof value==="string"&&Number.isFinite(Date.parse(value));
const isStage=(v:Stage|undefined):v is Stage=>!!v&&["pending","running","waiting","failed","complete"].includes(v.state);

export async function marketCards(now=new Date()){
 const day=reportDay(now);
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
  const incomplete=stages.filter(x=>x.stage.state!=="complete");
  const errors=incomplete.filter(x=>x.stage.state==="failed");
  const active=incomplete.filter(x=>x.stage.state==="running"&&safeTime(x.stage.updatedAt)&&now.getTime()-Date.parse(x.stage.updatedAt)<7*60000);
  const waiting=incomplete.filter(x=>x.stage.state==="waiting");
  const isolated=report?.engineVersion===8?STAGES.some(([market,route])=>market===mp.id&&report?.isolatedRoutes?.includes(route)):Array.isArray(report?.quarantined)&&report.quarantined.includes(mp.id);
  const warnings=stages.filter(x=>x.stage.warning);
  const blocked=!online||!!report?.blocked||isolated;
  const red=needsAttention({errors:errors.length,blocked:!!report?.blocked||isolated,online,overdue,
   recoveryClosed:localMinute>=1430||day!==currentDay});
  const green=!incomplete.length&&!warnings.length&&!isolated&&!report?.blocked;
  const kind=green?"success":isolated||report?.blocked||errors.length&&red?"failure":
   incomplete.length&&(overdue||red)?"attention":warnings.length?"partial":"progress";
  const title=mp.label+" · "+({success:"Завершено",progress:"Выполняется",partial:"Предварительные данные",attention:"Требуется внимание",failure:"Ошибка"})[kind];
  const labels=(items:typeof stages)=>items.map(x=>x.label+(x.stage.detail?" ("+x.stage.detail+")":"")).join("; ");
  const parts=[`Данные за ${formatDate(target+"T12:00:00Z")}.`];
  if(green)parts.push("Все этапы успешно завершены.");
  else {
   if(warnings.length)parts.push("Ожидают подтверждения: "+labels(warnings)+".");
   if(active.length)parts.push("В процессе: "+labels(active)+".");
   if(errors.length)parts.push("Ошибки: "+labels(errors)+".");
   if(waiting.length)parts.push("Ожидание: "+labels(waiting)+".");
   const pending=incomplete.filter(x=>!active.includes(x)&&!errors.includes(x)&&!waiting.includes(x));
   if(pending.length)parts.push("Не завершено: "+labels(pending)+".");
   if(blocked)parts.push(!online?"Нет актуальной связи с планировщиком.":report?.blocked?"Очередь остановлена до проверки предыдущего запроса.":"Отдельная очередь ожидает подтверждения предыдущего запроса; независимые очереди не блокируются.");
   else if(incomplete.length&&!red&&active.length===0)parts.push("Ожидает очереди или повторной попытки.");
  }
  const description=parts.join(" ");
  const times=stages.map(x=>x.stage.updatedAt).filter(safeTime).sort();
  const at=times.at(-1)??new Date(Date.parse(day+"T00:00:00Z")-175*60000).toISOString();
  // Same card per marketplace/day; a changed result reappears if dismissed.
  // No heartbeat/attempt count in revision: polling does not spam the inbox.
  const revision=createHash("sha256").update(kind).digest("hex").slice(0,16);
  return {id:`marketplace-status:${mp.id}:${day}`,kind,revision,marketplace:mp.id,marketplaceLabel:mp.label,title,
   completedAt:at,notificationAt:at,dataDate:formatDate(target+"T12:00:00Z"),updateTime:formatTime(at),
   notificationTime:formatTime(at),notificationDisplay:formatTime(at),description,href:"/admin/scheduler",
   severity:kind==="failure"?"critical":green||kind==="progress"?"info":"warning"};
 });
 return notifications;
}
