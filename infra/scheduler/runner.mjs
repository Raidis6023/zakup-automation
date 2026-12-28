import { diagnosticFacts } from "./diagnostics.mjs";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { sellerSlotOpen, validateJobs, validateMorningJobs, parallelEligibleJobs, workerKey, UNCONFIRMED_ATTEMPT, parallelSafety, workerLane, laneConflict, MAX_ACTIVE_LANES, reserveLedgerAttempt, finishLedgerAttempt, cancelLedgerAttempt, localMinute, SCHEDULER_REQUEST_TIMEOUT_MS } from "./schedule.mjs";

import { reportDay, createStatus, classifyResult, parallelRecoveryCandidates, promotionWarning, retryPolicy, maxRetryAt, supportNext, supportCompleted, supportUpdate, supportRetryAt, componentNames, componentSummary, componentResult, applyComponentResult, recoveryInterval, restoreAdvertisingStage, restoreYandexFinanceStage, advertisingBackgroundRoute, advertisingBackgroundStage, advertisingBackgroundDue, advertisingBackgroundDeadline, advertisingDailyInvalidated } from "./status.mjs";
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
  next.engineVersion=8;next.quarantinedLanes=[];next.isolatedRoutes=[];
  for (const [route, row] of Object.entries(next.stages)) {
    const prior=previous?.stages?.[route],names=componentNames(route);
    if(names.length&&prior?.components){
      // A new date requires fresh completion, but not a violation of the
      // previous component's provider cooldown or an all-sibling delay.
      for(const name of names){
        const part=prior.components[name];
        if(part?.complete!==true&&Date.parse(part?.retryAt)>now.getTime())
          row.components={...row.components,[name]:{complete:false,state:"waiting",retryAt:part.retryAt}};
      }
      row.retryAt=supportRetryAt(row,now.getTime(),route);
      continue;
    }
    const until = prior?.retryAt;
    if (Date.parse(until) > now.getTime() && !["window","history"].includes(prior?.retryScope)) row.retryAt = until;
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
        restoreAdvertisingStage(path,report.stages[path]);
        restoreYandexFinanceStage(path,report.stages[path]);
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
const running = new Map(); // canonical route -> actual attempt minute
let ledgerWrites=Promise.resolve(), storageFault=false;
function mutateLedger(change){
  const writing=ledgerWrites.then(async()=>{
    if(storageFault)throw Error("Scheduler ledger requires inspection");
    const next=Object.fromEntries(Object.entries(ledger).map(([key,paths])=>[key,[...paths]]));
    const value=change(next);
    if(value===false)return false;
    const cutoff=new Date(Date.now()-14*86400000).toISOString().slice(0,16);
    for(const key of Object.keys(next))if(key<cutoff&&!next[key].includes(UNCONFIRMED_ATTEMPT))delete next[key];
    try{
      const temp=statePath+".tmp";
      await writeFile(temp,JSON.stringify(next),{mode:0o600});
      await rename(temp,statePath);
    }catch(error){storageFault=true;throw error;}
    ledger=next;return true;
  });
  ledgerWrites=writing.catch(()=>{});
  return writing;
}
function refreshSafety(){
  const safety=parallelSafety(ledger,running);
  report.blocked=storageFault||safety.blocked;
  report.quarantinedLanes=safety.lanes;
  report.isolatedRoutes=safety.routes;
  // Coarse compatibility summary for earlier web versions.
  report.quarantined=[...new Set(safety.lanes.map(lane=>lane.replace(/_(core|ads)$/,"")))];
  return safety;
}
function matchesAt(now,state=report){
  return [...parallelEligibleJobs(jobs,now),...parallelRecoveryCandidates(jobs,state,now)]
    .filter(({job})=>sellerSlotOpen(job.path,now));
}
function canDispatch(worker){
  const safety=parallelSafety(ledger,running);
  return !storageFault&&!safety.blocked&&!safety.routes.includes(worker)&&
   running.size<MAX_ACTIVE_LANES&&![...running.keys()].some(active=>laneConflict(worker,active));
}

function retryDeadline(response, body) {
  const header = response.headers.get("retry-after");
  const headerTime = header && /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
  const until = Math.max(0, ...[headerTime, Date.parse(body?.retryAt), Date.parse(body?.report_retry_at), Date.parse(body?.advertising?.retryAt), Date.parse(body?.finance?.retryAt), Date.parse(body?.auxiliary?.retryAt)].filter(Number.isFinite));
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
    const state=report.stages[route],gap=recoveryInterval(route,state,t);
    if(m>=480&&m<1430&&t>=now.getTime()+gap)return future.toISOString();
    if(matchesAt(future).some(x=>workerKey(x.job.path)===route&&!ledger[x.key]?.some(p=>workerKey(p)===route)))return future.toISOString();
  }
  return providerRetry;
}
async function callJob(job, key, attemptKey, background=false) {
  const start = Date.now();
  const route=workerKey(job.path),before=report.stages[route];
  const support=componentNames(route).length?supportNext(before,start,route):null;
  try {
    const response = await fetch(origin.origin + job.path, {
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + secret, Accept: "application/json", "X-Panda-Scheduler-Attempt": attemptKey, "X-Panda-Scheduler-Engine":"8", "X-Panda-Scheduler-Route":route, ...(background?{"X-Panda-Scheduler-Background":"1"}:{}), ...(support?{"X-Panda-Scheduler-Component":support,"X-Panda-Scheduler-Completed":supportCompleted(before,route).join(",")}:{}) },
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
    const preserve=background&&advertisingBackgroundStage(route,before)&&outcome.state!=="complete"&&!advertisingDailyInvalidated(route,body,targetDay);
    if(preserve)before.detail="Фоновая сверка: "+outcome.detail;
    else if(background&&outcome.state==="complete")Object.assign(before,{state:"complete",detail:outcome.detail});
    else updateStage(job,outcome.state,outcome.detail);
    const stage = report.stages[workerKey(job.path)];
    if(route==="/api/agents/ozon-finance-ads"&&outcome.state==="complete")stage.cpcReviewVersion=1;
    const facts=diagnosticFacts(body);
    // Use saved campaign completion time, never heartbeat time or UUID age.
    const progress=body?.history_progress??body?.advertising;
    const progressDay=progress?.progress_day??progress?.report_from;
    if(progress&&progressDay===targetDay){
      const at=Date.parse(progress.last_progress_at);
      if(Number.isFinite(at)&&at<=Date.now())stage.adProgressAt=new Date(at).toISOString();
      stage.adObservedAt??=new Date().toISOString();
    }
    const componentProtocol=!!support&&body?.performed_component===support&&supportUpdate(stage,body,Date.now(),route);
    const providerRetry=componentProtocol?supportRetryAt(stage,Date.now(),route):retryDeadline(response,body);
    stage.retryAt=outcome.state==="complete"?null:providerRetry;
    const scope=body?.retry_scope??body?.advertising?.retry_scope;
    stage.retryScope=["window","history","provider"].includes(scope)?scope:(support?"window":"provider");
    const previous=componentProtocol?stage.componentPolicies?.[support]:stage.retryPolicy;
    const policy=retryPolicy(previous,componentProtocol?body?.results?.[support]:body,componentProtocol?(stage.components?.[support]?.state??outcome.state):outcome.state,Date.now(),facts.category,route);
    if(componentProtocol){
      stage.componentPolicies={...stage.componentPolicies,[support]:stage.components?.[support]?.complete?null:policy};
      if(policy?.nextAt&&!stage.components?.[support]?.complete){
        stage.components={...stage.components,[support]:{...stage.components?.[support],complete:false,retryAt:maxRetryAt(stage.components?.[support]?.retryAt,policy.nextAt)}};
        stage.lastComponent=support;
      }
      stage.retryAt=supportRetryAt(stage,Date.now(),route);
      stage.retryPolicy=null;
    }else stage.retryPolicy=policy;
    // Do not hide a previous component failure while progressing a sibling.
    if(componentProtocol){const summary=componentSummary(stage,route);if(summary){stage.state=summary.state;stage.detail=summary.detail+(outcome.detail?"; "+outcome.detail:"");}}
    if(policy?.deferred){
      stage.detail=(stage.detail?stage.detail+"; ":"")+(facts.category==="AUTH"?"Отложено: ошибка авторизации":"Отложено: "+policy.unchanged+" попыток без изменения результата");
    }
    if(advertisingBackgroundRoute(route)){
      if(route==="/api/agents/yandex-finance-cron"&&outcome.state==="complete")
        stage.financeHistoryPending=body?.history_done!==true;
      if(route==="/api/agents/wb-finance-ads-cron"&&typeof body?.advertising?.archive_pending==="boolean")
        stage.wbArchivePending=body.advertising.archive_pending;
      if(!preserve)stage.warning=outcome.state==="complete"?promotionWarning(route,body?.warning_reports,body?.report_warning):null;
      if(advertisingBackgroundStage(route,stage)){
        stage.retryAt=advertisingBackgroundDeadline(route,Date.now(),providerRetry,policy?.nextAt);
        stage.retryScope=scope==="provider"||facts.category==="AUTH"||facts.category==="RATE_LIMIT"&&scope!=="history"?"provider":route==="/api/agents/ozon-finance-ads"?"history":"window";
        stage.retryPolicy=null;
      }
    }else if (route==="/api/agents/yandex-finance-campaigns-cron" && Number.isSafeInteger(body?.warning_reports)) {
      stage.warning = promotionWarning(route,body.warning_reports,body.report_warning);
    }
    const retryAt=stage.state==="complete"?(advertisingBackgroundStage(route,stage)?stage.retryAt:null):nextPossibleRetry(job,maxRetryAt(stage.retryAt,stage.retryPolicy?.nextAt));
    await saveReport();
    // Only a completed HTTP exchange confirms the handler returned.
    await mutateLedger(next=>finishLedgerAttempt(next,attemptKey,job.path));
    // Send normalized metadata only; telemetry cannot block a completed job.
    // A successful sibling must neither close another component's error
    // nor generate a spurious UNCONFIRMED error just because the group failed.
    const telemetryState=componentProtocol?(stage.state==="complete"?"complete":stage.components?.[support]?.state==="failed"?"failed":"waiting"):background&&advertisingBackgroundStage(route,stage)&&outcome.state==="complete"?"waiting":outcome.state;
    if(telemetryState==="failed"||telemetryState==="complete"||facts.category!=="UNCONFIRMED"){
      try { await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{
        method:"POST",redirect:"error",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
        body:JSON.stringify({route:workerKey(job.path),state:telemetryState,httpStatus:response.status,targetDay,retryAt,schedulerVersion,warning:stage.warning,...diagnosticFacts(body)}),
        signal:AbortSignal.timeout(6000),
      }); } catch { /* Scheduler status remains on disk. */ }
    }
    console.log(JSON.stringify({
      event: "job_finished", minute: key, path: job.path,
      httpStatus: response.status, ok: logicalSuccess,
      durationMs: Date.now() - start,
    }));
  } catch (error) {
    running.delete(route);
    refreshSafety();
    const reason=error instanceof Error && error.name==="TimeoutError"?"Превышено время ожидания (330 с)":"Ответ не подтверждён";
    if(background&&advertisingBackgroundStage(route,report.stages[route])){
      report.stages[route].detail="Фоновая сверка: "+reason+"; требуется сверка";
    }else updateStage(job,"failed",reason+"; требуется сверка");
    await saveReport().catch(()=>{});
    console.error(JSON.stringify({
      event: "job_error", minute: key, path: job.path,
      type: error instanceof Error ? error.name : "UnknownError",
      requiresReview: true,
    }));
  } finally {
    running.delete(workerKey(job.path));
    refreshSafety();
    await saveReport().catch(()=>{});
  }
}

const lastReconcile=new Map();
async function reconcileUnknown(unknown,now){
  // Read at most one exact terminal receipt per isolated lane per tick.
  // Concurrent reads do not serialize unrelated marketplaces.
  const visited=new Set(),candidates=[];
  for(const entry of unknown){
    if(visited.has(entry.lane)||now.getTime()-(lastReconcile.get(entry.route)??0)<60000)continue;
    visited.add(entry.lane);lastReconcile.set(entry.route,now.getTime());candidates.push(entry);
  }
  await Promise.all(candidates.map(async({key,path,route,lane})=>{
    try{
      const cycle=reportDay(new Date(key+":00Z"));
      const targetDay=new Date(Date.parse(cycle+"T00:00:00Z")-86400000).toISOString().slice(0,10);
      const response=await fetch(origin.origin+"/api/internal/scheduler-diagnostics",{
        method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
        body:JSON.stringify({action:route==="/api/ozon/daily-sync"?"reconcile_ozon":"reconcile_lane",route,attemptKey:key,targetDay}),
        redirect:"error",signal:AbortSignal.timeout(6000),
      });
      if(!response.ok)return;
      const evidence=await response.json();
      if(evidence?.verified!==true||!["complete","failed","waiting"].includes(evidence.state))return;
      if(cycle===report.day){
        const job=jobs.find(j=>j.path===route);
        const previous=report.stages[route];
        const preserve=evidence.background===true&&advertisingBackgroundStage(route,previous)&&evidence.state!=="complete"&&evidence.daily_invalidated!==true;
        if(preserve)previous.detail="Фоновая сверка: предыдущий запрос завершён; разрешено штатное восстановление";
        else if(evidence.background===true&&evidence.state==="complete")Object.assign(previous,{state:"complete",detail:"Результат подтверждён по журналу"});
        else updateStage(job,evidence.state,evidence.state==="complete"?"Результат подтверждён по журналу":"Предыдущий запрос завершён; разрешено штатное восстановление");
        if(applyComponentResult(report.stages[route],evidence.component,route)){
          const stage=report.stages[route],summary=componentSummary(stage,route);
          if(summary)Object.assign(stage,summary);
          stage.retryAt=supportRetryAt(stage,now.getTime(),route);
        }else if(Date.parse(evidence.retryAt)>now.getTime())report.stages[route].retryAt=evidence.retryAt;
        if(advertisingBackgroundRoute(route)){
          const stage=report.stages[route];
          // Re-evaluate pending dates from the database after a recovered receipt.
          if(route==="/api/agents/yandex-finance-cron"&&evidence.state==="complete")stage.financeHistoryPending=true;
          if(route==="/api/agents/wb-finance-ads-cron"&&typeof evidence.wbArchivePending==="boolean")
            stage.wbArchivePending=evidence.wbArchivePending;
          if(!preserve)stage.warning=evidence.state==="complete"?promotionWarning(route,evidence.warning?.reports,evidence.warning):null;
          if(advertisingBackgroundStage(route,stage)){
            stage.retryAt=advertisingBackgroundDeadline(route,now.getTime(),evidence.retryAt);
            stage.retryScope=route==="/api/agents/ozon-finance-ads"&&evidence.retry_scope==="history"?"history":"provider";stage.retryPolicy=null;
          }else if(stage.state==="complete"){stage.retryAt=null;stage.retryPolicy=null;}
        }else if(route==="/api/agents/yandex-finance-campaigns-cron")report.stages[route].warning=promotionWarning(route,evidence.warning?.reports,evidence.warning);
        await saveReport();
      }
      await mutateLedger(next=>finishLedgerAttempt(next,key,path));
      console.log(JSON.stringify({event:route==="/api/ozon/daily-sync"?"ozon_attempt_reconciled":"lane_attempt_reconciled",minute:key,lane,state:evidence.state}));
    }catch{/* No durable proof: retain only the affected lane's quarantine. */}
  }));
}
async function tick() {
  if(stopping||ticking)return;
  ticking=true;
  try{
    await pollControl(new Date());
    let now=new Date();
    // Never update a different reporting cycle with a late result.
    if(report.day!==reportDay(now)){
      if(running.size){await saveReport();return;}
      report=newCycle(now,report);
    }
    let safety=refreshSafety();
    await saveReport();
    if(stopping||storageFault||safety.blocked)return;
    if(safety.unknown.length)await reconcileUnknown(safety.unknown,now);
    now=new Date();
    if(report.day!==reportDay(now)){
      if(running.size)return;
      report=newCycle(now,report);
    }
    safety=refreshSafety();await saveReport();
    if(stopping||report.blocked||control.paused||!controlAvailable)return;
    const matches=matchesAt(now);
    const targetDay=new Date(Date.parse(report.day+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    matches.sort((a,b)=>Number(retryRequests.some(r=>r.targetDay===targetDay&&r.route===workerKey(b.job.path)))-Number(retryRequests.some(r=>r.targetDay===targetDay&&r.route===workerKey(a.job.path))));
    for(const {job,key} of matches){
      if(stopping||running.size>=MAX_ACTIVE_LANES||storageFault)break;
      const worker=workerKey(job.path);
      if(!canDispatch(worker))continue;
      const background=advertisingBackgroundDue(worker,report.stages[worker],Date.now());
      if(report.stages[worker]?.state==="complete"&&!background)continue;
      now=new Date();
      if (Date.parse(report.stages[worker]?.retryAt) > now.getTime()) continue;
      if(Date.parse(report.stages[worker]?.retryPolicy?.nextAt)>now.getTime()&&!retryRequests.some(r=>r.targetDay===targetDay&&r.route===worker))continue;
      if(componentNames(worker).length&&!supportNext(report.stages[worker],now.getTime(),worker))continue;
      if(worker==="/api/agents/ozon-finance-cron"&&report.stages["/api/agents/ozon-finance-plan"].state!=="complete")continue;
      if(worker==="/api/agents/ozon-finance-ads"&&report.stages["/api/agents/ozon-finance-cron"].state!=="complete")continue;
      if(running.has(worker) || ledger[key]?.some(path => workerKey(path) === worker))continue;
      const requested=retryRequests.find(r=>r.targetDay===targetDay&&r.route===worker);
      if(requested&&!await claimRetry(requested,worker,targetDay))continue;
      if(requested)retryRequests=retryRequests.filter(r=>r.id!==requested.id);
      const dispatchNow=new Date();
      if(stopping||reportDay(dispatchNow)!==report.day)break;
      if(!matchesAt(dispatchNow).some(match=>match.job.path===job.path&&match.key===key)||!canDispatch(worker))continue;
      const currentKey=dispatchNow.toISOString().slice(0,16);
      const previousStage={...report.stages[worker]};
      running.set(worker,currentKey);
      let reserved;
      try{reserved=await mutateLedger(next=>reserveLedgerAttempt(next,key,currentKey,job.path));}
      catch(error){running.delete(worker);throw error;}
      if(!reserved){running.delete(worker);continue;}
      // The persisted marker now belongs to this exact active request.
      if(!background)updateStage(job,"running");
      try{await saveReport();}catch(error){running.delete(worker);storageFault=true;throw error;}
      const sendNow=new Date();
      const beforeDispatch={...report,stages:{...report.stages,[worker]:previousStage}};
      const stillEligible=reportDay(sendNow)===report.day&&matchesAt(sendNow,beforeDispatch).some(match=>match.job.path===job.path&&match.key===key);
      if(stopping||!stillEligible||storageFault){
        // No network request was sent. Remove only our exact reservation.
        running.delete(worker);
        await mutateLedger(next=>cancelLedgerAttempt(next,key,currentKey,job.path));
        report.stages[worker]=previousStage;refreshSafety();await saveReport();
        if(stopping)break;
        continue;
      }
      void callJob(job,key,currentKey,background);
      // Do not wait for this handler. Fill other eligible lanes.
    }
  }catch(error){
    refreshSafety();
    await saveReport().catch(()=>{});
    console.error("Scheduler tick failed",error instanceof Error?error.name:"Unknown");
  }finally{ticking=false;}
}

console.log(JSON.stringify({
  event: "scheduler_started", engineVersion:8, lanes:MAX_ACTIVE_LANES, jobs: jobs.length, timezone: "UTC",
  privateOrigin: origin.origin,
}));
let stopping = false;
const timer = setInterval(() => { void tick(); }, 10_000);
// Do not queue time-sensitive reminders behind marketplace imports.
async function reminders(){
  if(stopping)return;
  try {
    const r=await fetch(origin.origin+"/api/internal/notification-tick",{
      method:"POST",headers:{Authorization:"Bearer "+secret},redirect:"error",signal:AbortSignal.timeout(45000)
    });
    if(!r.ok)console.error("Notification worker HTTP",r.status);
  }catch{ console.error("Notification worker unavailable"); }
}
const notificationTimer=setInterval(()=>void reminders(),60000);
function drain() {
  clearInterval(notificationTimer);
  stopping = true;
  clearInterval(timer);
}
process.on("SIGTERM", drain);
process.on("SIGINT", drain);
await saveReport();
await tick();
