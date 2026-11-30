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
export const OZON_SCHEDULER_REQUEST_TIMEOUT_MS = 330_000;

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
