import { diagnosticFacts } from "./diagnostics.mjs";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { validateJobs, validateMorningJobs, eligibleJobs, workerKey, UNCONFIRMED_ATTEMPT, queueSafety, uncertainOzonSlots, localMinute, SCHEDULER_REQUEST_TIMEOUT_MS } from "./schedule.mjs";

import { reportDay, createStatus, classifyResult, recoveryCandidates, promotionWarning, retryPolicy, maxRetryAt, supportNext, supportCompleted, supportUpdate, supportRetryAt } from "./status.mjs";
import { initialControl, parseSavedControl, parseControlReply, applyControlCommand, controlSnapshot } from "./control.mjs";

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
const controlPath = join(stateDir, "control.json");
let control = initialControl();
try {
  control = parseSavedControl(JSON.parse(await readFile(controlPath, "utf8")));
} catch (error) {
  if (error.code !== "ENOENT") throw new Error("Cannot load scheduler control state");
}
let controlCheckedAt = null;
let controlAvailable = false;
let retryRequests = [];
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
    if (Date.parse(until) > now.getTime() && !["window","history"].includes(previous?.stages?.[route]?.retryScope)) row.retryAt = until;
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
let reportWrites = Promise.resolve();
function saveReport() {
  report.checkedAt=new Date().toISOString();
  report.control=controlSnapshot(control,controlCheckedAt,controlAvailable);
  const targetDay=new Date(Date.parse(report.day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
  report.queuedRoutes=[...new Set(retryRequests.filter(r=>r.targetDay===targetDay).map(r=>r.route))];
  const snapshot=JSON.stringify(report);
  // Heartbeats and a finishing HTTP request can save concurrently. Serialize
  // atomic replacements so neither writer can remove the other's temp file.
  const writing=reportWrites.then(async()=>{
    const temp=reportPath+".tmp";
    await writeFile(temp,snapshot,{mode:0o600});
    await rename(temp,reportPath);
  });
  reportWrites=writing.catch(()=>{});
  return writing;
}
function updateStage(job,state,detail="") {
  const row=report.stages[workerKey(job.path)];
  if(!row)throw Error("Unknown marketplace stage");
  Object.assign(row,{state,detail,updatedAt:new Date().toISOString()});
  if(state==="running")row.attempts++;
}
let ticking = false;
async function pollControl(now){
  try{
    const r=await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{
      headers:{Authorization:"Bearer "+secret},redirect:"error",signal:AbortSignal.timeout(3000),
    });
    if(!r.ok)throw Error("Scheduler command channel unavailable");
    const data=parseControlReply(await r.json());
    const next=applyControlCommand(control,data.control,now);
    if(next!==control){
      const temp=controlPath+".tmp";
      await writeFile(temp,JSON.stringify(next),{mode:0o600});
      await rename(temp,controlPath);
      control=next;
    }
    retryRequests=data.requests;
    controlCheckedAt=new Date().toISOString();
    controlAvailable=true;
    // ACK is repeatable. A lost response must not revert a durable pause or
    // make an already applied command run twice after a process restart.
    if(data.control && data.control.id===control.lastCommandId && !data.control.acknowledged){
      try{await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{
        method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
        body:JSON.stringify({action:"ack_control",id:data.control.id,command:data.control.action}),
        redirect:"error",signal:AbortSignal.timeout(3000),
      });}catch{/* The applied state remains durable; retry ACK on the next poll. */}
    }
  }catch{
    // Keep the last durable pause, but require a new successful read before
    // dispatching anything after a transport, protocol or persistence failure.
    controlAvailable=false;
  }
}
async function claimRetry(request,route,targetDay){
  try{const r=await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},body:JSON.stringify({action:"claim_retry",id:request.id,route,targetDay}),redirect:"error",signal:AbortSignal.timeout(3000)});return r.ok && (await r.json()).ok===true;}catch{return false;}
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
    if([...eligibleJobs(jobs,future),...recoveryCandidates(jobs,report,future)].some(x=>workerKey(x.job.path)===route&&!ledger[x.key]?.some(p=>workerKey(p)===route)))return future.toISOString();
  }
  return providerRetry;
}
async function callJob(job, key, attemptKey) {
  const start = Date.now();
  const route=workerKey(job.path),before=report.stages[route];
  const support=route==="/api/agents/ozon-finance-support-cron"?supportNext(before,start):null;
  try {
    const response = await fetch(origin.origin + job.path, {
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + secret, Accept: "application/json", "X-Panda-Scheduler-Attempt": attemptKey, ...(support?{"X-Panda-Scheduler-Component":support,"X-Panda-Scheduler-Completed":supportCompleted(before).join(",")}:{}) },
      signal: AbortSignal.timeout(SCHEDULER_REQUEST_TIMEOUT_MS),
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
    const stage = report.stages[workerKey(job.path)];
    const facts=diagnosticFacts(body);
    if(support)supportUpdate(stage,body,Date.now());
    const providerRetry=outcome.state==="complete"?null:support?supportRetryAt(stage,Date.now()):retryDeadline(response, body);
    stage.retryAt=providerRetry;
    const scope=body?.retry_scope??body?.advertising?.retry_scope;
    stage.retryScope=["window","history","provider"].includes(scope)?scope:(support?"window":"provider");
    const previous=support?stage.componentPolicies?.[support]:stage.retryPolicy;
    const policy=retryPolicy(previous,support?body?.results?.[support]:body,outcome.state,Date.now(),facts.category);
    if(support){
      stage.componentPolicies={...stage.componentPolicies,[support]:stage.components?.[support]?.complete?null:policy};
      if(policy?.nextAt&&!stage.components?.[support]?.complete){
        stage.components={...stage.components,[support]:{complete:false,retryAt:maxRetryAt(stage.components?.[support]?.retryAt,policy.nextAt)}};
        stage.lastComponent=support;
      }
      stage.retryAt=supportRetryAt(stage,Date.now());
      stage.retryPolicy=null;
    }else stage.retryPolicy=policy;
    if(policy?.deferred){
      stage.detail=(outcome.detail?outcome.detail+"; ":"")+(facts.category==="AUTH"?"Отложено: ошибка авторизации":"Отложено: "+policy.unchanged+" попыток без изменения результата");
    }
    const retryAt=outcome.state==="complete"?null:nextPossibleRetry(job,maxRetryAt(stage.retryAt,stage.retryPolicy?.nextAt));
    if (workerKey(job.path)==="/api/agents/yandex-finance-campaigns-cron" && Number.isSafeInteger(body?.warning_reports)) {
      stage.warning = promotionWarning(workerKey(job.path), body.warning_reports, body.report_warning);
    }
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
        body:JSON.stringify({route:workerKey(job.path),state:outcome.state,httpStatus:response.status,targetDay,retryAt,schedulerVersion,warning:stage.warning,...diagnosticFacts(body)}),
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
    // This poll and heartbeat stay alive while a marketplace request drains.
    // A user pause never interrupts that request or clears its ledger marker.
    await pollControl(new Date());
    await saveReport();
    if(stopping)return;
    // One HTTP request in flight across ALL marketplaces. Daily tasks
    // delayed by a preceding task remain eligible within their own window.
    if (running.size > 0) return;
    let now=new Date();
    if(report.day!==reportDay(now)) {report=newCycle(now, report);await saveReport();}
    let safety=queueSafety(ledger,now);
    if(safety.ozonSlots.length)await reconcileOzon(safety.ozonSlots,now);
    now=new Date();
    if(report.day!==reportDay(now)){report=newCycle(now,report);await saveReport();}
    safety=queueSafety(ledger,now);
    const blocked=safety.blocked, quarantined=safety.ozonSlots.length?["ozon"]:[];
    if(report.blocked!==blocked || JSON.stringify(report.quarantined)!==JSON.stringify(quarantined) || !report.checkedAt || now.getTime()-Date.parse(report.checkedAt)>60000){
      report.blocked=blocked;report.quarantined=quarantined;await saveReport();
    }
    if (stopping || blocked || control.paused || !controlAvailable) return;
    const matches = [...eligibleJobs(jobs, now),...recoveryCandidates(jobs,report,now)];
    const targetDay=new Date(Date.parse(report.day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    matches.sort((a,b)=>Number(retryRequests.some(r=>r.targetDay===targetDay&&r.route===workerKey(b.job.path)))-Number(retryRequests.some(r=>r.targetDay===targetDay&&r.route===workerKey(a.job.path))));
    for (const {job, key} of matches) {
      const worker = workerKey(job.path);
      if(quarantined.includes(report.stages[worker]?.marketplace))continue;
      if(report.stages[worker]?.state==="complete")continue;
      if (Date.parse(report.stages[worker]?.retryAt) > now.getTime()) continue;
      if(Date.parse(report.stages[worker]?.retryPolicy?.nextAt)>now.getTime()&&!retryRequests.some(r=>r.targetDay===targetDay&&r.route===worker))continue;
      if(worker==="/api/agents/ozon-finance-support-cron"&&!supportNext(report.stages[worker],now.getTime()))continue;
      // Do not run ledger import ahead of its required planning step.
      if(worker==="/api/agents/ozon-finance-cron" && report.stages["/api/agents/ozon-finance-plan"].state!=="complete")continue;
      if (running.has(worker) || ledger[key]?.some(path => workerKey(path) === worker)) continue;
      // A recovery invocation of this worker in the same current minute
      // must not repeat an already executed daily slot (and vice versa).
      let currentKey = new Date().toISOString().slice(0, 16);
      // Do not mix an unresolved marker with another dispatch in the same slot.
      if(ledger[currentKey]?.includes(UNCONFIRMED_ATTEMPT))continue;
      if (key !== currentKey && ledger[currentKey]?.some(path => workerKey(path) === worker)) continue;
      const requested=retryRequests.find(r=>r.targetDay===targetDay&&r.route===worker);
      // Claim before writing an uncertainty marker. A refused/lost claim is
      // not a dispatched HTTP request and must not quarantine this worker.
      if(requested && !await claimRetry(requested,worker,targetDay))continue;
      if(requested)retryRequests=retryRequests.filter(r=>r.id!==requested.id);
      // Reading/claiming a command can cross a schedule boundary. Recheck
      // the live window before persisting a dispatch, including on SIGTERM.
      const dispatchNow=new Date();
      if(stopping || reportDay(dispatchNow)!==report.day)break;
      if(![...eligibleJobs(jobs,dispatchNow),...recoveryCandidates(jobs,report,dispatchNow)]
        .some(match=>match.job.path===job.path && match.key===key))continue;
      currentKey=dispatchNow.toISOString().slice(0,16);
      if(ledger[currentKey]?.includes(UNCONFIRMED_ATTEMPT))continue;
      if(key!==currentKey && ledger[currentKey]?.some(path=>workerKey(path)===worker))continue;
      const previousSlots=new Map([...new Set([key,currentKey])].map(slot=>[slot,ledger[slot]]));
      const previousStage={...report.stages[worker]};
      ledger[key] = [...(ledger[key] ?? []), job.path];
      if (currentKey !== key) ledger[currentKey] = [...(ledger[currentKey] ?? []), job.path];
      ledger[currentKey] = [...(ledger[currentKey] ?? []), UNCONFIRMED_ATTEMPT];
      // Persist BEFORE a request to avoid duplicate executions after restart.
      await persist();
      updateStage(job,"running");
      await saveReport();
      const sendNow=new Date();
      const beforeDispatch={...report,stages:{...report.stages,[worker]:previousStage}};
      const stillEligible=reportDay(sendNow)===report.day &&
        [...eligibleJobs(jobs,sendNow),...recoveryCandidates(jobs,beforeDispatch,sendNow)]
          .some(match=>match.job.path===job.path && match.key===key);
      if(stopping || !stillEligible){
        // No HTTP request has been sent yet. Remove only this reservation;
        // never clear a marker belonging to an already dispatched attempt.
        // A slow state-volume write must not overrun the handoff window.
        const reservedSlots=new Map([...previousSlots.keys()].map(slot=>[slot,ledger[slot]]));
        for(const [slot,paths] of previousSlots){if(paths===undefined)delete ledger[slot];else ledger[slot]=paths;}
        try{await persist();}catch(error){for(const [slot,paths] of reservedSlots)ledger[slot]=paths;throw error;}
        report.stages[worker]=previousStage;
        await saveReport();
        return;
      }
      running.add(worker);
      // Do not hold the tick lock across a 330-second marketplace request:
      // control commands and heartbeat must still be processed every tick.
      void callJob(job, key, currentKey);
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
