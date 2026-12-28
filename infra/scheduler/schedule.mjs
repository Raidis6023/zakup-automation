export function parseDailySchedule(value) {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(value);
  if (!match) throw new Error("Only fixed daily UTC schedules are supported");
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (minute > 59 || hour > 23) throw new Error("Invalid UTC schedule");
  return { minute, hour };
}

export function parseSchedule(value) {
  if (/^\d{1,2} \d{1,2} \* \* \*$/.test(value)) {
    return { kind: "daily", ...parseDailySchedule(value) };
  }
  const interval = /^\*\/(5|10) \* \* \* \*$/.exec(value);
  if (interval) return { kind: "every-minutes", step: Number(interval[1]), offset: 0 };
  if (value === "5-59/10 * * * *") {
    return { kind: "every-minutes", step: 10, offset: 5 };
  }
  throw new Error("Unsupported UTC cron schedule");
}

export function validateJobs(jobs) {
  if (!Array.isArray(jobs) || !jobs.length) throw new Error("Empty scheduler job list");
  const seen = new Set();
  return jobs.map((job) => {
    if (
      !job || typeof job.path !== "string" ||
      !/^\/api\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+$/.test(job.path) ||
      typeof job.schedule !== "string"
    ) throw new Error("Invalid scheduler route");
    const uniqueKey = job.path + "|" + job.schedule;
    if (seen.has(uniqueKey)) throw new Error("Duplicate scheduler path and rule");
    seen.add(uniqueKey);
    return { path: job.path, cron: parseSchedule(job.schedule) };
  });
}

export function minuteKey(date) {
  return date.toISOString().slice(0, 16);
}

export function dueJobs(jobs, date) {
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const seen = new Set();
  return jobs.filter((job) => {
    const cron = job.cron;
    const due = cron.kind === "daily"
      ? cron.hour === hour && cron.minute === minute
      : minute >= cron.offset && (minute - cron.offset) % cron.step === 0;
    if (!due || seen.has(job.path)) return false;
    seen.add(job.path);
    return true;
  });
}

// Retry aliases execute the same underlying worker. Serialize by worker, not URL.
const WORKER_ALIASES = new Map(Object.entries({
  "/api/agents/ozon-finance-ads-retry-morning": "/api/agents/ozon-finance-ads",
  "/api/agents/ozon-finance-ads-retry-afternoon": "/api/agents/ozon-finance-ads",
  "/api/agents/ozon-finance-ads-retry-evening": "/api/agents/ozon-finance-ads",
  "/api/agents/ozon-finance-retry": "/api/agents/ozon-finance-cron",
  "/api/agents/yandex-finance-campaigns-retry-morning": "/api/agents/yandex-finance-campaigns-cron",
  "/api/agents/yandex-finance-campaigns-retry-evening": "/api/agents/yandex-finance-campaigns-cron",
  "/api/agents/yandex-finance-retry": "/api/agents/yandex-finance-cron"
}));
export function workerKey(path) {
  return WORKER_ALIASES.get(path) || path;
}

// Krasnoyarsk UTC+7; Moscow midnight is 04:00 Krasnoyarsk.
// Leave six minutes at each handoff for the 330-second HTTP timeout.
export const SCHEDULER_REQUEST_TIMEOUT_MS = 330_000;

export const WINDOWS = Object.freeze({
  ozon: { start: 245, end: 360 },
  wb: { start: 360, end: 410 },
  yandex: { start: 410, end: 480 },
});
export const HANDOFF_BUFFER_MINUTES = 6;
export function marketWindow(path) {
  if (/^\/api\/(?:agents\/)?ozon(?:[-/])/.test(path)) return WINDOWS.ozon;
  if (/^\/api\/(?:agents\/|china\/)?wb(?:[-/])/.test(path)) return WINDOWS.wb;
  if (/^\/api\/(?:agents\/)?yandex(?:[-/])/.test(path)) return WINDOWS.yandex;
  throw new Error("No marketplace window for " + path);
}
// Includes retry aliases and v8 background recovery.
// The scheduler checks on minute boundaries, in Krasnoyarsk (UTC+7).
export function ozonAdSlot(iso){
 if(!iso||!Number.isFinite(Date.parse(iso)))return null;
 const at=new Date(Math.ceil(Date.parse(iso)/60000)*60000);
 const minute=localMinute(at);
 const start=OZON_AD_START;
 const offset=minute>=1430?1440-minute+start:Math.max(0,start-minute);
 return new Date(at.getTime()+offset*60000).toISOString();
}
const OZON_AD_START=670;
export function sellerSlotOpen(path,date){
  const route=workerKey(path);
  const start=route==="/api/agents/ozon-finance-cron"?640:
    route==="/api/agents/ozon-finance-ads"?OZON_AD_START:0;
  return localMinute(date)>=start;
}
export function localMinute(date) {
  return (date.getUTCHours()*60 + date.getUTCMinutes() + 420) % 1440;
}
function localDailyMinute(cron) {
  return (cron.hour*60 + cron.minute + 420) % 1440;
}
export function validateMorningJobs(jobs) {
  for (const job of jobs) {
    const w = marketWindow(job.path);
    if (job.cron.kind === "daily") {
      const m = localDailyMinute(job.cron);
      if (m < w.start || m >= w.end-HANDOFF_BUFFER_MINUTES)
        throw new Error("Daily slot outside marketplace window: " + job.path);
    }
  }
  return jobs;
}
const RECOVERY_NOT_BEFORE = new Map([
  ["/api/agents/ozon-finance-ads", 280],
  ["/api/agents/yandex-finance-cron", 420],
  ["/api/agents/yandex-finance-campaigns-cron", 430],
]);
// Daily jobs remain eligible after their nominal minute until their own
// marketplace cutoff. Recovery jobs never queue outside the current minute.
export function eligibleJobs(jobs, date) {
  const m = localMinute(date), key = minuteKey(date);
  const daily = [], recovery = [];
  for (const job of jobs) {
    const w = marketWindow(job.path);
    if (m < w.start || m >= w.end-HANDOFF_BUFFER_MINUTES) continue;
    if (job.cron.kind === "daily") {
      const slot = localDailyMinute(job.cron);
      if (slot > m) continue;
      const scheduled = new Date(date.getTime() - (m-slot)*60000);
      daily.push({job, key: minuteKey(scheduled), slot});
    } else if (m >= (RECOVERY_NOT_BEFORE.get(job.path) ?? w.start)
      && dueJobs([job], date).length) {
      recovery.push({job, key, slot: m});
    }
  }
  return [...daily.sort((a,b)=>a.slot-b.slot), ...recovery];
}

export const UNCONFIRMED_ATTEMPT = "__panda_unconfirmed_attempt__";
function localDay(date) {
  return new Date(date.getTime() + 420*60000).toISOString().slice(0,10);
}
// A timeout/disconnect or restart does not prove the previous server handler
// has stopped. Refuse another automatic launch in the same morning.
export function hasUnconfirmedAttempt(ledger, now) {
  const day = localDay(now);
  return Object.entries(ledger).some(([key, paths]) =>
    paths.includes(UNCONFIRMED_ATTEMPT) &&
    localDay(new Date(key + ":00Z")) === day);
}

/** Only the sales/stock Ozon route is isolated; other unknown outcomes fail closed.
 * The marker immediately follows the dispatched route in the minute ledger.
 * Retain Ozon uncertainty across cycles until there is durable evidence.
 */
export function uncertainOzonSlots(ledger) {
  return Object.entries(ledger).filter(([,paths]) =>
    paths.filter(p=>p===UNCONFIRMED_ATTEMPT).length===1 &&
    paths[paths.indexOf(UNCONFIRMED_ATTEMPT)-1]==="/api/ozon/daily-sync"
  ).map(([key])=>key);
}
export function queueSafety(ledger,now) {
  const ozonSlots=uncertainOzonSlots(ledger);
  const remaining=Object.fromEntries(Object.entries(ledger).filter(([key])=>!ozonSlots.includes(key)));
  return {ozonSlots,blocked:hasUnconfirmedAttempt(remaining,now)};
}


// v8: one executor per independent lane, six logical queues in one process.
// Aliases always share the canonical worker's lane.
export const LANES = Object.freeze(["ozon_core","ozon_ads","wildberries_core","wildberries_ads","yandex_market_core","yandex_market_ads"]);
const ROUTE_LANES=new Map([
 ["/api/ozon/daily-sync","ozon_core"],
 ["/api/agents/ozon-finance-plan","ozon_core"],
 ["/api/agents/ozon-finance-cron","ozon_core"],
 ["/api/agents/ozon-finance-support-cron","ozon_core"],
 ["/api/agents/ozon-finance-ads","ozon_ads"],
 ["/api/wb/daily-sync","wildberries_core"],
 ["/api/agents/wb-finance-cron","wildberries_core"],
 ["/api/china/wb-operational-sales-sync","wildberries_core"],
 ["/api/agents/wb-finance-history-cron","wildberries_core"],
 ["/api/agents/wb-finance-ads-cron","wildberries_ads"],
 ["/api/yandex/daily-sync","yandex_market_core"],
 ["/api/agents/yandex-finance-cron","yandex_market_core"],
 ["/api/agents/yandex-finance-campaigns-cron","yandex_market_ads"],
]);
export const MAX_ACTIVE_LANES=LANES.length;
export function workerLane(path){return ROUTE_LANES.get(workerKey(path))??null;}
// Finance and promotion generation share Yandex's report quota. Ordinary
// product/stock/sales requests are not the asynchronous report generator.
const ymReports=new Set(["/api/agents/yandex-finance-cron","/api/agents/yandex-finance-campaigns-cron"]);
export function laneConflict(a,b){
 const left=workerKey(a),right=workerKey(b),lane=workerLane(left);
 return !lane||!workerLane(right)||lane===workerLane(right)||(ymReports.has(left)&&ymReports.has(right));
}
export function parallelEligibleJobs(jobs,date){
 const m=localMinute(date),key=minuteKey(date),daily=[],recovery=[];
 // Preserve original first dispatch times, but remove inter-market handoffs.
 if(m>=480-HANDOFF_BUFFER_MINUTES)return [];
 for(const job of jobs){
  const w=marketWindow(job.path);
  if(!workerLane(job.path)||m<w.start)continue;
  if(job.cron.kind==="daily"){
   const slot=localDailyMinute(job.cron);
   if(slot<=m)daily.push({job,key:minuteKey(new Date(date.getTime()-(m-slot)*60000)),slot});
  }else if(m>=(RECOVERY_NOT_BEFORE.get(job.path)??w.start)&&dueJobs([job],date).length)
   recovery.push({job,key,slot:m});
 }
 return [...daily.sort((a,b)=>a.slot-b.slot),...recovery];
}
// Preserve the v2 on-disk minute ledger, including unresolved old entries.
// The marker belongs to its exact preceding route, never to the whole minute.
export function scanAttempts(ledger,active=new Map()){
 const unknown=[],seen=new Set();let malformed=false;
 for(const [key,paths] of Object.entries(ledger)){
  for(let i=0;i<paths.length;i++){
   if(paths[i]!==UNCONFIRMED_ATTEMPT)continue;
   const path=paths[i-1],route=typeof path==="string"?workerKey(path):null;
   if(!route||!workerLane(route)||seen.has(route)){malformed=true;continue;}
   seen.add(route);
   if(active.get(route)!==key)unknown.push({key,path,route,lane:workerLane(route)});
  }
 }
 return {unknown,malformed};
}
export function parallelSafety(ledger,active=new Map()){
 const {unknown,malformed}=scanAttempts(ledger,active);
 const lanes=[...new Set(unknown.map(x=>x.lane))];
 const routes=[...ROUTE_LANES.keys()].filter(route=>unknown.some(x=>laneConflict(route,x.route)));
 return {blocked:malformed,unknown,lanes,routes};
}
export function reserveLedgerAttempt(ledger,key,attemptKey,path){
 const worker=workerKey(path);
 if(!workerLane(worker)||ledger[key]?.some(p=>workerKey(p)===worker)||
    ledger[attemptKey]?.some(p=>workerKey(p)===worker))return false;
 if(key!==attemptKey)ledger[key]=[...(ledger[key]??[]),path];
 ledger[attemptKey]=[...(ledger[attemptKey]??[]),path,UNCONFIRMED_ATTEMPT];
 return true;
}
export function finishLedgerAttempt(ledger,attemptKey,path){
 const entries=ledger[attemptKey]??[];
 const indices=entries.flatMap((p,i)=>p===UNCONFIRMED_ATTEMPT&&entries[i-1]===path?[i]:[]);
 if(indices.length!==1)throw Error("Missing or ambiguous ledger reservation");
 const next=[...entries];next.splice(indices[0],1);ledger[attemptKey]=next;
}
export function cancelLedgerAttempt(ledger,key,attemptKey,path){
 finishLedgerAttempt(ledger,attemptKey,path);
 for(const slot of new Set([key,attemptKey])){
  const entries=ledger[slot]??[];
  const idx=entries.lastIndexOf(path);
  if(idx<0)throw Error("Missing unsent reservation");
  const next=[...entries];next.splice(idx,1);
  if(next.length)ledger[slot]=next;else delete ledger[slot];
 }
}
