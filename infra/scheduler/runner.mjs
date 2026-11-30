import { diagnosticFacts } from "./diagnostics.mjs";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { validateJobs, validateMorningJobs, eligibleJobs, workerKey, UNCONFIRMED_ATTEMPT, queueSafety, uncertainOzonSlots, localMinute, OZON_SCHEDULER_REQUEST_TIMEOUT_MS } from "./schedule.mjs";

import { reportDay, createStatus, classifyResult, recoveryCandidates } from "./status.mjs";

const ENABLE_VALUE = "CUTOVER_CONFIRMED";
const schedulerVersion=/^[0-9a-f]{7,40}$/.test(process.env.PANDA_RELEASE_SHA??"")?process.env.PANDA_RELEASE_SHA:null;
if (process.env.SCHEDULER_ENABLED !== ENABLE_VALUE) {
  console.error("Panda scheduler disabled: migration cutover was not confirmed");
  process.exit(78);
}

const internalUrl = process.env.INTERNAL_APP_URL?.trim();
if (!internalUrl) throw new Error("INTERNAL_APP_URL is required");
const origin = new URL(internalUrl);
if (origin.origin !== "http://panda-web:3000" || origin.pathname !== "/" ||
    origin.search || origin.hash || origin.username || origin.password) {
  throw new Error("Cron can only access the private internal HTTP service");
}

const secretPath = process.env.CRON_SECRET_FILE || "/run/secrets/cron_secret";
const secret = (await readFile(secretPath, "utf8")).trim();
if (secret.length < 32) throw new Error("Missing or unsafe CRON_SECRET");

const dailyJobs = JSON.parse(await readFile(new URL("./jobs.json", import.meta.url), "utf8"));
const recoveryJobs = JSON.parse(await readFile(new URL("./recovery-jobs.json", import.meta.url), "utf8"));
const jobs = validateMorningJobs(validateJobs([...dailyJobs, ...recoveryJobs]));
const stateDir = process.env.SCHEDULER_STATE_DIR || "/state";
const statePath = join(stateDir, "ledger.json");
await mkdir(stateDir, { recursive: true });
let ledger = {};
try {
  const saved = JSON.parse(await readFile(statePath, "utf8"));
  if (!saved || typeof saved !== "object" || Array.isArray(saved) ||
      !Object.entries(saved).every(([slot, paths]) =>
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(slot) && Number.isFinite(Date.parse(slot + ":00Z")) &&
        Array.isArray(paths) && paths.every(path => path === UNCONFIRMED_ATTEMPT || jobs.some(job => job.path === path)))) {
    throw new Error("Invalid scheduler ledger");
  }
  ledger = saved;
} catch (error) {
  if (error.code !== "ENOENT") throw new Error("Cannot load scheduler ledger");
}

const reportPath = join(stateDir, "marketplace-status.json");
function newCycle(now, previous) {
  const next = createStatus(reportDay(now));
  for (const [route, row] of Object.entries(next.stages)) {
    const until = previous?.stages?.[route]?.retryAt;
    if (Date.parse(until) > now.getTime()) row.retryAt = until;
  }
  return next;
}
let report = newCycle(new Date());
try {
  const saved = JSON.parse(await readFile(reportPath,"utf8"));
  report = newCycle(new Date(), saved);
  if(saved.day===report.day && saved.stages) {
    for(const path of Object.keys(report.stages)) {
      const old=saved.stages[path];
      if(old && ["pending","running","waiting","failed","complete"].includes(old.state)) {
        Object.assign(report.stages[path],old);
        if(old.state==="running") Object.assign(report.stages[path],{state:"failed",detail:"Прерванный запуск требует проверки"});
      }
    }
  }
} catch(e) { if(e.code!=="ENOENT") throw new Error("Cannot load scheduler status"); }
async function saveReport() {
  report.checkedAt=new Date().toISOString();
  const temp=reportPath+".tmp";
  await writeFile(temp,JSON.stringify(report),{mode:0o600});
  await rename(temp,reportPath);
}
function updateStage(job,state,detail="") {
  const row=report.stages[workerKey(job.path)];
  if(!row)throw Error("Unknown marketplace stage");
  Object.assign(row,{state,detail,updatedAt:new Date().toISOString()});
  if(state==="running")row.attempts++;
}
let ticking = false;
let lastRetryPoll=0;
let retryRequests=[];
async function pollRetries(now){
  if(now.getTime()-lastRetryPoll<60000)return;
  lastRetryPoll=now.getTime();
  try{const r=await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{headers:{Authorization:"Bearer "+secret},redirect:"error",signal:AbortSignal.timeout(3000)});if(r.ok){const data=await r.json();retryRequests=Array.isArray(data.requests)?data.requests:[];}}catch{/* Normal recovery remains available. */}
}
async function claimRetry(request,route,targetDay){
  try{const r=await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},body:JSON.stringify({action:"claim_retry",id:request.id,route,targetDay}),redirect:"error",signal:AbortSignal.timeout(3000)});return r.ok;}catch{return false;}
}
const running = new Set();

async function persist() {
  const cutoff = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 16);
  const unresolved=new Set(uncertainOzonSlots(ledger));
  for (const key of Object.keys(ledger)) {
    if (key < cutoff && !unresolved.has(key)) delete ledger[key];
  }
  const temp = statePath + ".tmp";
  await writeFile(temp, JSON.stringify(ledger), { mode: 0o600 });
  await rename(temp, statePath);
}

function retryDeadline(response, body) {
  const header = response.headers.get("retry-after");
  const headerTime = header && /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
  const until = Math.max(0, ...[headerTime, Date.parse(body?.retryAt), Date.parse(body?.advertising?.retryAt)].filter(Number.isFinite));
  return until > Date.now() && until <= 8.64e15 ? new Date(until).toISOString() : null;
}

function nextPossibleRetry(job,providerRetry){
  const now=new Date(),start=Math.max(now.getTime()+60000,Date.parse(providerRetry)||0),route=workerKey(job.path);
  // Respect the current ledger and morning windows; 08:00 onward uses the
  // existing minimum 15-minute recovery interval. This is an estimate,
  // not a promise that an earlier task or provider will not delay the queue.
  for(let t=Math.ceil(start/60000)*60000;t<now.getTime()+86400000;t+=60000){
    const future=new Date(t),m=localMinute(future);
    if(reportDay(future)!==report.day)break;
    if(m>=480&&m<1430&&t>=now.getTime()+900000)return future.toISOString();
    if(eligibleJobs(jobs,future).some(x=>workerKey(x.job.path)===route&&!ledger[x.key]?.some(p=>workerKey(p)===route)))return future.toISOString();
  }
  return providerRetry;
}
async function callJob(job, key, attemptKey) {
  const start = Date.now();
  try {
    const response = await fetch(origin.origin + job.path, {
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + secret, Accept: "application/json", "X-Panda-Scheduler-Attempt": attemptKey },
      signal: AbortSignal.timeout(OZON_SCHEDULER_REQUEST_TIMEOUT_MS),
    });
    let logicalSuccess = response.ok;
    let body=null;
    // Do not log response bodies, because integrations can contain sensitive data.
    // Read the entire body; an aborted body must leave the uncertainty marker.
    const raw = await response.text();
    if (response.headers.get("content-type")?.includes("application/json")) {
      try {
        const json = JSON.parse(raw);
        body=json;
        if (json && json.ok === false) logicalSuccess = false;
      } catch {
        logicalSuccess = false;
      }
    } else {
      logicalSuccess = false;
    }
    const targetDay=new Date(Date.parse(report.day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    const outcome=classifyResult(job.path,logicalSuccess,body,targetDay,response.status);
    updateStage(job,outcome.state,outcome.detail);
    const providerRetry = retryDeadline(response, body);
    const retryAt = outcome.state==="complete"?null:nextPossibleRetry(job,providerRetry);
    report.stages[workerKey(job.path)].retryAt = providerRetry;
    await saveReport();
    // Only a completed HTTP exchange confirms the handler returned.
    const recorded = ledger[attemptKey];
    ledger[attemptKey] = recorded.filter(path => path !== UNCONFIRMED_ATTEMPT);
    try {
      await persist();
    } catch (error) {
      ledger[attemptKey] = recorded;
      throw error;
    }
    // Send normalized metadata only; telemetry cannot block a completed job.
    if(outcome.state==="failed"||outcome.state==="complete"||diagnosticFacts(body).category!=="UNCONFIRMED"){
      try { await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{
        method:"POST",redirect:"error",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
        body:JSON.stringify({route:workerKey(job.path),state:outcome.state,httpStatus:response.status,targetDay,retryAt,schedulerVersion,...diagnosticFacts(body)}),
        signal:AbortSignal.timeout(6000),
      }); } catch { /* Scheduler status remains on disk. */ }
    }
    console.log(JSON.stringify({
      event: "job_finished", minute: key, path: job.path,
      httpStatus: response.status, ok: logicalSuccess,
      durationMs: Date.now() - start,
    }));
  } catch (error) {
    const isOzon=workerKey(job.path)==="/api/ozon/daily-sync";
    if(isOzon)report.quarantined=["ozon"];else report.blocked=true;
    const reason=error instanceof Error && error.name==="TimeoutError"?"Превышено время ожидания (330 с)":"Ответ не подтверждён";
    updateStage(job,"failed",reason+"; требуется сверка");
    await saveReport().catch(()=>{});
    console.error(JSON.stringify({
      event: "job_error", minute: key, path: job.path,
      type: error instanceof Error ? error.name : "UnknownError",
      requiresReview: true,
    }));
  } finally {
    running.delete(workerKey(job.path));
  }
}

let lastReconcile=0;
async function reconcileOzon(slots,now){
  if(!slots.length||now.getTime()-lastReconcile<60000)return;
  lastReconcile=now.getTime();
  const route="/api/ozon/daily-sync";
  for(const key of slots){
    try{
      const cycle=reportDay(new Date(key+":00Z"));
      const targetDay=new Date(Date.parse(cycle+"T00:00:00Z")-86400000).toISOString().slice(0,10);
      const response=await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{
        method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
        body:JSON.stringify({action:"reconcile_ozon",route,attemptKey:key,targetDay}),
        redirect:"error",signal:AbortSignal.timeout(6000),
      });
      if(!response.ok)continue;
      const evidence=await response.json();
      if(evidence?.verified!==true||!["complete","failed","waiting"].includes(evidence.state))continue;
      if(cycle===report.day){
        const job=jobs.find(j=>j.path===route);
        updateStage(job,evidence.state,evidence.state==="complete"?"Результат подтверждён по журналу":"Предыдущий запрос завершён; разрешено штатное восстановление");
        if(Date.parse(evidence.retryAt)>now.getTime())report.stages[route].retryAt=evidence.retryAt;
        await saveReport();
      }
      const previous=ledger[key];
      ledger[key]=previous.filter(p=>p!==UNCONFIRMED_ATTEMPT);
      try{await persist();}catch{ledger[key]=previous;throw Error("Cannot persist reconciliation");}
      console.log(JSON.stringify({event:"ozon_attempt_reconciled",minute:key,state:evidence.state}));
    }catch{/* No durable proof: retain quarantine, do not repeat Ozon. */}
  }
}
async function tick() {
  if (stopping || ticking) return;
  ticking = true;
  try {
    // One HTTP request in flight across ALL marketplaces. Daily tasks
    // delayed by a preceding task remain eligible within their own window.
    if (running.size > 0) return;
    const now=new Date();
    if(report.day!==reportDay(now)) {report=newCycle(now, report);await saveReport();}
    let safety=queueSafety(ledger,now);
    if(safety.ozonSlots.length){await reconcileOzon(safety.ozonSlots,now);safety=queueSafety(ledger,now);}
    const blocked=safety.blocked, quarantined=safety.ozonSlots.length?["ozon"]:[];
    if(report.blocked!==blocked || JSON.stringify(report.quarantined)!==JSON.stringify(quarantined) || !report.checkedAt || now.getTime()-Date.parse(report.checkedAt)>60000){
      report.blocked=blocked;report.quarantined=quarantined;await saveReport();
    }
    if (blocked) return;
    const matches = [...eligibleJobs(jobs, now),...recoveryCandidates(jobs,report,now)];
    const targetDay=new Date(Date.parse(report.day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    if(localMinute(now)>=480&&localMinute(now)<1430&&matches.length){await pollRetries(now);matches.sort((a,b)=>Number(retryRequests.some(r=>r.targetDay===targetDay&&r.route===workerKey(b.job.path)))-Number(retryRequests.some(r=>r.targetDay===targetDay&&r.route===workerKey(a.job.path))));}
    for (const {job, key} of matches) {
      const worker = workerKey(job.path);
      if(quarantined.includes(report.stages[worker]?.marketplace))continue;
      if(report.stages[worker]?.state==="complete")continue;
      if (Date.parse(report.stages[worker]?.retryAt) > now.getTime()) continue;
      // Do not run ledger import ahead of its required planning step.
      if(worker==="/api/agents/ozon-finance-cron" && report.stages["/api/agents/ozon-finance-plan"].state!=="complete")continue;
      if (running.has(worker) || ledger[key]?.some(path => workerKey(path) === worker)) continue;
      // A recovery invocation of this worker in the same current minute
      // must not repeat an already executed daily slot (and vice versa).
      const currentKey = new Date().toISOString().slice(0, 16);
      // Do not mix an unresolved marker with another dispatch in the same slot.
      if(ledger[currentKey]?.includes(UNCONFIRMED_ATTEMPT))continue;
      if (key !== currentKey && ledger[currentKey]?.some(path => workerKey(path) === worker)) continue;
      const requested=retryRequests.find(r=>r.targetDay===targetDay&&r.route===worker);
      ledger[key] = [...(ledger[key] ?? []), job.path];
      if (currentKey !== key) ledger[currentKey] = [...(ledger[currentKey] ?? []), job.path];
      ledger[currentKey] = [...(ledger[currentKey] ?? []), UNCONFIRMED_ATTEMPT];
      // Persist BEFORE a request to avoid duplicate executions after restart.
      await persist();
      updateStage(job,"running");
      await saveReport();
      running.add(worker);
      if(requested){await claimRetry(requested,worker,targetDay);retryRequests=retryRequests.filter(r=>r.id!==requested.id);}
      await callJob(job, key, currentKey);
      break;
    }
  } catch (error) {
    console.error("Scheduler tick failed", error instanceof Error ? error.name : "Unknown");
  } finally {
    ticking = false;
  }
}

console.log(JSON.stringify({
  event: "scheduler_started", jobs: jobs.length, timezone: "UTC",
  privateOrigin: origin.origin,
}));
let stopping = false;
const timer = setInterval(() => { void tick(); }, 10_000);
function drain() {
  stopping = true;
  clearInterval(timer);
}
process.on("SIGTERM", drain);
process.on("SIGINT", drain);
await saveReport();
await tick();
