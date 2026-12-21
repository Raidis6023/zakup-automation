import { allowed, catalog, type Tool } from "./catalog";
import { sectionPopularity } from "./popularity";
import { appearanceCounts } from "./appearance";

export const dayMs=86400000;
export function dayAt(ms=Date.now()) { return new Date(ms+7*3600000).toISOString().slice(0,10); }
export function shift(day:string, delta:number) {
  return new Date(Date.parse(day)+delta*dayMs).toISOString().slice(0,10);
}
function valid(day:string) {
  return /^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&shift(day,0)===day;
}
export function range(from:string,to:string,now=Date.now()) {
  const today=dayAt(now);
  if (!valid(from)||!valid(to)||to>today||from>to||from<shift(today,-390))return null;
  const days=1+(Date.parse(to)-Date.parse(from))/dayMs;
  if(days>180)return null;
  const previous=shift(from,-days);
  return {from,to,days,previous,until:shift(from,-1),fetchFrom:previous<shift(today,-390)?from:previous};
}
export type Period=NonNullable<ReturnType<typeof range>>;
export type Filters={role:string;market:string;mode:string;entry:string;section:string;state:string};
export type UsageEvent={
  day:string;actor:string;role:string;mode:string;feature:string;entry:string;market:string;
  action:string;stage:string;reason:string;duration:number|null;operation:string|null;flow:string|null;
  parent:string|null;ts:number|null;n:number;
};
export type Snapshot={
  resetPeriods?:{from:string;to:string}[];
  start:string|null;enabled:boolean;checked:string|null;verified:boolean;last:string|null;gaps:string[];
  events:UsageEvent[];access:{day:string;actor:string;role:string;admin:boolean}[];
  jobs:{day:string;market:string;step:number;state:string;attempts:number}[];
};
const sum=(rows:UsageEvent[])=>rows.reduce((s,e)=>s+e.n,0);
const people=(rows:UsageEvent[])=>new Set(rows.map(e=>e.actor));
const success=(e:UsageEvent)=>e.stage==="result";
const count=(rows:UsageEvent[],stage:string)=>sum(rows.filter(e=>e.stage===stage));
const stop=new Set(["error","denied","cancel","partial","empty","unknown"]);
const paths:Record<string,string>={"proc.demand":"proc.draft","proc.draft":"proc.handoff","proc.handoff":"ved.accept"};
function breakdown(rows:UsageEvent[],key:"action"|"entry"|"market"|"reason"|"stage") {
  const counts:Record<string,number>={};
  for (const row of rows) {
    const name=row[key]||"unknown";
    counts[name]=(counts[name]||0)+row.n;
  }
  return Object.entries(counts).sort((a,b)=>b[1]-a[1]);
}
function conversion(id:string,results:UsageEvent[],all:UsageEvent[],now:number) {
  if(!paths[id]||results.some(e=>!e.ts))return null;
  const starts=new Map<string,number>();
  for(const e of results) if(e.flow && e.ts && (id!=="proc.demand"||e.reason==="needed")) {
    starts.set(e.flow,Math.min(starts.get(e.flow)??Infinity,e.ts));
  }
  const matched=new Set<string>();
  for(const next of all){
    const link=id==="proc.demand"?next.parent:next.flow;
    if(!link||next.feature!==paths[id]||!success(next)||!next.ts)continue;
    const t=starts.get(link);
    if(t!==undefined&&next.ts>=t&&next.ts<=t+7*dayMs)matched.add(link);
  }
  let done=0,eligible=0,waiting=0;
  for(const [key,time] of starts) {
    if(time+7*dayMs>now){waiting++;continue;}
    eligible++;
    if(matched.has(key))done++;
  }
  return {next:paths[id],done,eligible,waiting};
}
function periodStats(snapshot:Snapshot,from:string,to:string,filters:Filters,now:number) {
  const {role,entry,market,mode}=filters;
  const slice=!!(role||entry||market||mode);
  const days=1+(Date.parse(to)-Date.parse(from))/dayMs;
  const inPeriod=(e:{day:string;role:string})=>e.day>=from&&e.day<=to&&(!role||e.role===role);
  const access=snapshot.access.filter(a=>inPeriod(a)&&(mode!=="admin"||a.admin));
  const active=snapshot.events.filter(e=>inPeriod(e)&&(!mode||mode===e.mode));
  const working=new Set(active.filter(e=>e.stage!=="exposure"&&!(e.feature==="settings.appearance"&&e.stage==="result")).map(e=>e.actor+e.day));
  const scoped=active.filter(e=>(!market||e.market===market)&&(!entry||e.entry===entry));
  const byDay=new Set(snapshot.access.map(a=>a.day));
  const terminal=new Map(snapshot.events.filter(e=>e.operation&&e.stage!=="start").map(e=>[e.operation,e]));
  const missingDays=Array.from({length:days},(_,i)=>shift(from,i)).filter(d=>!byDay.has(d)).length;
  const reset=snapshot.resetPeriods?.some(r=>r.from<=to&&r.to>=from);
  const coverage= !snapshot.enabled?"off":!snapshot.start||to<snapshot.start?"before":reset?"gap":
    missingDays||from<snapshot.start||!snapshot.last||Date.parse(snapshot.last)<now-2*dayMs?"gap":
    !snapshot.verified?"checking":"ok";
  const groupSize=new Set(access.map(a=>a.actor)).size;
  function stats(tool:Tool) {
    const applicable=access.filter(a=>allowed(tool,a.role,a.admin));
    const eligible=new Set(applicable.map(a=>a.actor+a.day));
    const audience=new Set(applicable.map(a=>a.actor));
    const workingAudience=new Set(applicable.filter(a=>working.has(a.actor+a.day)).map(a=>a.actor));
    const rows=scoped.filter(e=>e.feature===tool.id&&eligible.has(e.actor+e.day));
    const exposures=people(rows.filter(e=>e.stage==="exposure"));
    const visitors=people(rows.filter(e=>e.stage==="visit"));
    const operations=rows.filter(e=>e.stage!=="visit"&&e.stage!=="exposure");
    const completed=operations.filter(success);
    const outcomes=operations.filter(e=>e.stage!=="start");
    const starters=operations.filter(e=>e.stage==="start");
    const paired=new Set(starters.map(e=>e.operation).filter(Boolean));
    const results=people(completed);
    const daysWithResults=new Set(completed.map(e=>e.actor+e.day));
    const errors=operations.filter(e=>stop.has(e.stage));
    const unsupported=tool.state!=="live"||!tool.pilot;
    const small=slice&&audience.size>0&&(groupSize<3||audience.size<3||people(rows.filter(e=>e.stage!=="exposure")).size<3);
    const priorTraffic=snapshot.events.some(e=>e.feature===tool.id&&e.day<from&&e.stage==="result");
    const stale=!!(snapshot.gaps.includes(tool.id)|| (days>=7&&(operations.length||priorTraffic)&&
      operations.every(e=>e.day<shift(to,-3))&&active.some(e=>e.day>=shift(to,-2)&&e.stage==="visit")));
    const state=small?"private":unsupported?"unwired":stale?"gap":coverage;
    const unavailable=small||coverage==="off"||coverage==="before";
    const safe=(n:number)=>unavailable||(!n&&state!=="ok")?null:n;
    const value=(n:number)=>unsupported?null:safe(n);
    const sized=(n:number)=>unavailable||(n>0&&n<3&&slice)||(!n&&coverage!=="ok")?null:n;
    const duration=completed.flatMap(e=>e.duration==null?[]:[e.duration]).sort((a,b)=>a-b);
    const percentile=(p:number)=>duration[Math.ceil(duration.length*p)-1]??null;
    const attempts=outcomes.filter(e=>!e.operation||!paired.has(e.operation));
    let expired=0,pending=0,finished=0,unknown=0;
    const historical=from<shift(dayAt(now),-89);
    for(const start of starters) {
      if(!start.ts)continue;
      if(start.ts+1800000>now){pending++;continue;}
      expired++;
      const end=terminal.get(start.operation);
      if(!end||!end.ts||end.ts>start.ts+1800000)unknown++;
      else if(success(end))finished++;
    }
    const midpoint=shift(from,Math.floor(days/2));
    const first=people(completed.filter(e=>e.day<midpoint));
    const again=people(completed.filter(e=>e.day>=midpoint));
    const returning=[...first].filter(a=>again.has(a)).length;
    const detail=unavailable||unsupported||(!rows.length&&state!=="ok")?null:{
      median:duration.length?Math.round((duration[Math.floor((duration.length-1)/2)]+duration[Math.floor(duration.length/2)])/2):null,
      p90:duration.length>=10?percentile(.9):null, timed:duration.length,
      firstPass:tool.id==="mp.heatmap"?sum(completed.filter(e=>e.reason!=="retry")):null,
      withoutNeed:tool.id==="proc.demand"?sum(completed.filter(e=>e.reason==="no_need")):null,
      daysPerPerson:results.size?Math.round(daysWithResults.size*10/results.size)/10:null,
      first:sized(first.size),returning:sized(returning),
      completion:historical||!starters.length?null:{expired,pending,finished,unknown},
      retries:count(completed.filter(e=>e.reason==="retry"),"result")+sum(operations.filter(e=>e.action.startsWith("retry"))),
      conversion:historical?null:conversion(tool.id,completed,snapshot.events,now),
      actions:breakdown(outcomes,"action"),sources:breakdown(rows.filter(e=>e.stage!=="exposure"&&e.stage!=="start"),"entry"),
      markets:breakdown(outcomes,"market"),reasons:breakdown(errors.map(e=>({...e,reason:e.reason||e.stage})),"reason"),
      stages:breakdown(outcomes,"stage"),
      timeline:Array.from({length:days},(_,i)=>{
        const day=shift(from,i);
        return {day,value:byDay.has(day)?value(sum(completed.filter(e=>e.day===day))):null};
      }),
    };
    return {id:tool.id,state, audience:sized(audience.size),active:sized(workingAudience.size),
      seen:safe(exposures.size),visitors:safe(visitors.size),views:safe(count(rows.filter(e=>e.action!=="command"),"visit")),
      people:value(results.size),results:value(sum(completed)), attempts:historical&&starters.length?null:value(sum(starters)+sum(attempts)),
      failures:value(count(errors,"error")),empty:value(count(errors,"empty")),detail};
  }
  const recent=shift(to,-3);
  return {missingDays,coverage,stats,access,scoped,
    hasVisits:active.some(e=>e.day>=recent&&e.stage==="visit"&&e.action!=="command")};
}
export function report(s:Snapshot,p:Period,f:Filters,now=Date.now()){
  const current=periodStats(s,p.from,p.to,f,now);
  const old=periodStats(s,p.previous,p.until,f,now);
  const rows=catalog.filter(t=>(!f.section||t.section===f.section)&&(!f.state||t.state===f.state)
    &&(!f.market||(!t.id.startsWith("ozon.")||f.market==="ozon")&&(!t.id.startsWith("wb.")||f.market==="wildberries")
      &&(!t.id.startsWith("ym.")||f.market==="yandex_market"))).map(t=>{
    const item=current.stats(t);
    const prev=old.stats(t);
    return {...item,previous:prev.state==="ok"&&item.state==="ok"?prev.results:null,
      previousMedian:prev.state==="ok"&&item.state==="ok"?prev.detail?.median:null};
  });
  const jobs=s.enabled?s.jobs.filter(j=>j.day>=p.from&&j.day<=p.to&&(!f.market||j.market===f.market)):[];
  const sections=sectionPopularity(current,old,p,f,s.gaps);
  const appearance=s.enabled&&rows.some(r=>r.id==="settings.appearance"&&r.state!=="private")
    ?appearanceCounts(current.scoped,!!(f.role||f.market||f.mode||f.entry)):null;
  return {period:p,rows,sections,appearance,enabled:s.enabled,verified:s.verified,start:s.start,checked:s.checked,
    missingDays:current.missingDays,coverage:current.coverage,issues:s.gaps,
    scheduled:jobs.length?{runs:jobs.length,attempts:jobs.reduce((n,j)=>n+j.attempts,0),
      done:jobs.filter(j=>j.state==="complete").length,failed:jobs.filter(j=>j.state==="failed").length}:null};
}
export type UsageReport=ReturnType<typeof report>;
