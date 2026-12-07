import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDailySchedule, parseSchedule, validateJobs, minuteKey, dueJobs, workerKey, validateMorningJobs, eligibleJobs, localMinute, marketWindow, WINDOWS, HANDOFF_BUFFER_MINUTES, SCHEDULER_REQUEST_TIMEOUT_MS, UNCONFIRMED_ATTEMPT, hasUnconfirmedAttempt, queueSafety } from "../infra/scheduler/schedule.mjs";

import { STAGES, reportDay, needsAttention, createStatus, classifyResult, recoveryCandidates, promotionWarning } from "../infra/scheduler/status.mjs";
import { classifyLegacyOzonRateLimit, parseSchedulerAttemptKey, LEGACY_OZON_EVIDENCE_WINDOW_MS } from "../infra/scheduler/reconciliation.mjs";
const original = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons;
const migrated = JSON.parse(readFileSync(new URL("../infra/scheduler/jobs.json", import.meta.url), "utf8"));
assert.equal(original.length, 20);
assert.deepEqual(migrated.map(j=>j.path).sort(), original.map(j=>j.path).sort(), "Keep all legacy tasks with new times");
const recovery = JSON.parse(readFileSync(new URL("../infra/scheduler/recovery-jobs.json", import.meta.url), "utf8"));
assert.deepEqual(recovery, [
  {path:"/api/agents/ozon-finance-ads",schedule:"*/5 * * * *"},
  {path:"/api/agents/yandex-finance-cron",schedule:"*/10 * * * *"},
  {path:"/api/agents/yandex-finance-campaigns-cron",schedule:"5-59/10 * * * *"},
]);
const jobs = validateMorningJobs(validateJobs([...migrated, ...recovery]));
assert.equal(jobs.length, 23);
assert.deepEqual(parseSchedule("*/5 * * * *"), {kind:"every-minutes",step:5,offset:0});
assert.deepEqual(parseSchedule("5-59/10 * * * *"), {kind:"every-minutes",step:10,offset:5});
assert.deepEqual(parseDailySchedule("0 22 * * *"), { minute: 0, hour: 22 });
assert.throws(() => parseDailySchedule("* * * * *"));
assert.throws(() => parseDailySchedule("60 22 * * *"));
assert.throws(() => validateJobs([...migrated, migrated[0]]));
assert.equal(minuteKey(new Date("2026-11-19T22:00:30Z")), "2026-11-19T22:00");
assert.equal(localMinute(new Date("2026-11-19T21:00:00Z")), 240);
const eligible = utc => eligibleJobs(jobs, new Date(utc));
assert.deepEqual(eligible("2026-11-19T21:04:00Z"), []);
assert.equal(eligible("2026-11-19T21:05:00Z")[0].job.path, "/api/ozon/daily-sync");
assert.equal(eligible("2026-11-19T21:06:00Z")[0].key, "2026-11-19T21:05");
assert.equal(eligible("2026-11-19T23:00:00Z")[0].job.path, "/api/wb/daily-sync");
assert.equal(eligible("2026-11-19T23:50:00Z")[0].job.path, "/api/yandex/daily-sync");
assert.deepEqual(eligible("2026-11-20T00:54:00Z"), []);
assert.deepEqual(eligible("2026-11-20T00:55:00Z"), []);
assert.ok(hasUnconfirmedAttempt({"2026-11-19T21:05":[UNCONFIRMED_ATTEMPT]},new Date("2026-11-20T00:30:00Z")));
assert.ok(!hasUnconfirmedAttempt({"2026-11-19T21:05":[UNCONFIRMED_ATTEMPT]},new Date("2026-11-20T21:05:00Z")));
assert.deepEqual(eligible("2026-11-20T01:00:00Z"), []);
assert.deepEqual(eligible("2026-11-20T14:00:00Z"), []);
for(let minute=0;minute<1440;minute++){
  const date=new Date(Date.UTC(2026,10,20,0,minute));
  const m=localMinute(date), matches=eligibleJobs(jobs,date);
  for(const {job} of matches){
    const w=marketWindow(job.path);
    assert.ok(m>=w.start&&m<w.end-6);
  }
  assert.ok(new Set(matches.map(x=>marketWindow(x.job.path))).size<=1);
}

const rootDir = new URL("../", import.meta.url);
const routePath = path => "app" + path + "/route.ts";
const allScheduledPaths = [...new Set([...migrated, ...recovery].map(job => job.path))];
assert.ok(allScheduledPaths.length >= 20);
for (const scheduledPath of allScheduledPaths) {
  const file = routePath(scheduledPath);
  const source = readFileSync(new URL(file, rootDir), "utf8");
  assert.match(source, /export\s+async\s+function\s+GET\s*\(/,
    file + ": missing GET handler expected by scheduler");

  // Wrappers forward the original request to a sibling GET route that
  // performs the CRON_SECRET check; do not accept unguarded wrapper changes.
  if (!/process\s*\.\s*env\s*\.\s*CRON_SECRET\b/.test(source)) {
    const delegate = source.match(/import\s*\{\s*GET\s+as\s+\w+\s*\}\s*from\s*["'](\.\.[^"']+)["']/);
    assert.ok(delegate, file + ": no CRON_SECRET check or protected GET delegate");
    const target = new URL(delegate[1] + ".ts", new URL(file, rootDir));
    const protectedSource = readFileSync(target, "utf8");
    assert.match(protectedSource, /process\s*\.\s*env\s*\.\s*CRON_SECRET\b/,
      file + ": delegated GET route is missing its CRON_SECRET check");
  } else {
    assert.match(source, /authorization/i,
      file + ": CRON_SECRET is present but Authorization is not inspected");
  }
}


// Scheduler must join the existing panda-local network, not start another web.
const schedulerOverlay = readFileSync(new URL("../compose.scheduler.yaml", import.meta.url), "utf8");
assert.match(schedulerOverlay, /networks:\s*\n\s*- panda_shared/);
assert.match(schedulerOverlay, /panda_shared:\s*\n\s*external: true/);
assert.match(schedulerOverlay, /context: \.\/infra\/scheduler/);
assert.match(schedulerOverlay, /stop_grace_period: 6m/);
assert.doesNotMatch(schedulerOverlay, /^\s*ports:/m);

// Every scheduled path must reach its handler without a browser session.
const rootProxy = readFileSync(new URL("proxy.ts", rootDir), "utf8");
const sessionProxy = readFileSync(new URL("lib/supabase/proxy.ts", rootDir), "utf8");
for (const scheduledPath of allScheduledPaths) {
  assert.ok(rootProxy.includes('"' + scheduledPath + '"') || sessionProxy.includes('"' + scheduledPath + '"'),
    scheduledPath + ": missing cron authorization exception");
}
assert.match(sessionProxy, /CRON_API_ROUTES\.has\([\s\S]*?&&\s*hasValidCronAuthorization\(/);
assert.match(sessionProxy, /authorization ===\s*`Bearer \$\{cronSecret\}`/);
assert.equal(workerKey("/api/agents/ozon-finance-ads-retry-morning"), "/api/agents/ozon-finance-ads");
assert.equal(workerKey("/api/agents/ozon-finance-ads-retry-afternoon"), "/api/agents/ozon-finance-ads");
assert.equal(workerKey("/api/agents/ozon-finance-ads-retry-evening"), "/api/agents/ozon-finance-ads");
assert.equal(workerKey("/api/agents/ozon-finance-retry"), "/api/agents/ozon-finance-cron");
assert.equal(workerKey("/api/agents/yandex-finance-campaigns-retry-morning"), "/api/agents/yandex-finance-campaigns-cron");
assert.equal(workerKey("/api/agents/yandex-finance-campaigns-retry-evening"), "/api/agents/yandex-finance-campaigns-cron");
assert.equal(workerKey("/api/agents/yandex-finance-retry"), "/api/agents/yandex-finance-cron");
const runner = readFileSync(new URL("infra/scheduler/runner.mjs", rootDir), "utf8");
assert.match(runner, /running\.has\(worker\)/);
assert.match(runner, /running\.size>=MAX_ACTIVE_LANES/);
assert.match(runner, /parallelSafety\(ledger,running\)/);
assert.match(runner, /ledger\[key\]\?\.some\(path => workerKey\(path\) === worker\)/);
assert.match(runner, /running\.delete\(workerKey\(job\.path\)\)/);
console.log("PASS: 20 daily + 3 recovery UTC schedules, protected GET routes and shared local network");

const state=createStatus("2026-11-20");
assert.equal(reportDay(new Date("2026-11-19T21:04:00Z")),"2026-11-19");
assert.equal(reportDay(new Date("2026-11-19T21:05:00Z")),"2026-11-20");
assert.equal(new Set(STAGES.map(x=>x[1])).size,13);
assert.deepEqual([...new Set(migrated.map(j=>workerKey(j.path)))].sort(),STAGES.map(x=>x[1]).sort());
const result=(path,body)=>classifyResult(path,true,body,"2026-11-19",200).state;
assert.equal(result("/api/agents/ozon-finance-cron",{ok:true,phase:"import",remaining_days:2}),"waiting");
assert.equal(result("/api/agents/ozon-finance-cron",{ok:true,phase:"import",remaining_days:0,coverage_complete:true}),"complete");
assert.equal(result("/api/agents/ozon-finance-ads",{ok:true,phase:"idle",coverage_complete:false,daily_sku:{ok:true}}),"waiting");
assert.equal(result("/api/agents/yandex-finance-campaigns-cron",{ok:true,phase:"idle",coverage_complete:false}),"waiting");
assert.equal(result("/api/agents/yandex-finance-campaigns-cron",{ok:true,coverage_complete:true}),"complete");
assert.equal(result("/api/agents/wb-finance-cron",{ok:true,finance:{ok:true,status:"complete",to:"2026-11-19"},auxiliary:{orders:{ok:true,complete:true},advertising:{ok:true,status:"complete"},storage:{ok:true,status:"generating"}},finance_coverage_complete:true,ads_coverage_complete:true,storage_coverage_complete:false}),"waiting");
assert.equal(result("/api/ozon/daily-sync",{ok:true,writes_to_database:true,replenishment:{succeeded:true}}),"complete");
assert.equal(result("/api/ozon/daily-sync",{ok:true,writes_to_database:true,replenishment:{succeeded:false}}),"failed");
state.stages["/api/ozon/daily-sync"].state="complete";
assert.equal(recoveryCandidates(jobs,state,new Date("2026-11-20T00:59:00Z")).length,0);
assert.equal(recoveryCandidates(jobs,state,new Date("2026-11-20T01:00:00Z")).length,12);
assert.ok(!recoveryCandidates(jobs,state,new Date("2026-11-20T01:00:00Z")).some(x=>x.job.path==="/api/ozon/daily-sync"));
state.stages["/api/agents/ozon-finance-plan"].updatedAt="2026-11-20T00:59:00Z";
assert.ok(!recoveryCandidates(jobs,state,new Date("2026-11-20T01:00:00Z")).some(x=>x.job.path==="/api/agents/ozon-finance-plan"));
assert.match(schedulerOverlay,/panda_scheduler_state:\/var\/lib\/panda-scheduler:ro/);
assert.match(runner,/report\.stages\[worker\]\?\.state==="complete"/);
{
  const route="/api/agents/yandex-finance-campaigns-cron";
  const sample={report_day:"2026-11-23",offer_id:"Тестовый артикул 22",row:22};
  const body={ok:true,warning_reports:1,report_warning:sample,coverage_complete:true,failed_reports:0};
  const warning=promotionWarning(route,body.warning_reports,body.report_warning);
  assert.deepEqual(warning,{reports:1,...sample});
  assert.equal(promotionWarning("/api/agents/ozon-finance-plan",1,sample),null);
  assert.equal(promotionWarning(route,0,sample),null);
  assert.equal(promotionWarning(route,1,{offer_id:"A\nB"}).offer_id,"A B");
  assert.equal(result(route,{...body,coverage_complete:false}),"waiting");
  assert.equal(result(route,{...body,coverage_complete:false,failed_reports:1}),"failed");
  const status=createStatus("2026-11-20");
  Object.assign(status.stages[route],{state:result(route,body),warning});
  assert.equal(status.stages[route].state,"complete");
  assert.ok(!recoveryCandidates(jobs,status,new Date("2026-11-20T01:00:00Z")).some(x=>x.job.path===route));
}
console.log("PASS: unified marketplace status, partial financial results and delayed recovery");

import { pruneMarketplaceDismissals, isLegacyMarketplaceFailure } from "../lib/notifications/marketplace-lifecycle.mjs";
const todayCards=["marketplace-status:ozon:2026-11-20:aa","marketplace-status:wildberries:2026-11-20:bb","marketplace-status:yandex_market:2026-11-20:cc"];
const oldIds=["marketplace-status:ozon:2026-11-19:dd","marketplace-status:ozon:2026-11-20:ee","ozon:2026-11-19T05:00:00Z",todayCards[0],"server:00000000-0000-0000-0000-000000000001","task:123"];
assert.deepEqual(pruneMarketplaceDismissals(oldIds,todayCards),[todayCards[0],oldIds[4],oldIds[5]]);
assert.deepEqual(pruneMarketplaceDismissals(oldIds,todayCards.slice(0,2)),oldIds);
assert.deepEqual(pruneMarketplaceDismissals(oldIds,[todayCards[0],todayCards[1],"marketplace-status:yandex_market:2026-11-19:cc"]),oldIds);
assert.ok(isLegacyMarketplaceFailure({kind:"sync_failure",category:"sync",title:"Ошибка загрузки yandex_market"}));
assert.ok(!isLegacyMarketplaceFailure({kind:"sync_failure",category:"sync",title:"Ошибка загрузки 1С"}));
assert.ok(!isLegacyMarketplaceFailure({kind:"task_created",category:"tasks",title:"Ошибка загрузки ozon"}));
console.log("PASS: obsolete marketplace notification revisions expire without deleting personal notices");

const recovering = {errors: 0, blocked: false, online: true, overdue: true, recoveryClosed: false};
assert.equal(needsAttention(recovering), false, "live pending stages stay yellow after 08:00");
for (const stop of [{errors:1}, {blocked:true}, {online:false}, {recoveryClosed:true}]) {
  assert.equal(needsAttention({...recovering, ...stop}), true);
}
assert.equal(classifyResult("/api/china/wb-operational-sales-sync", true,
  {ok:true, complete:true, reused:true, dateTo:"2026-11-12"}, "2026-11-12", 200).state, "complete");
assert.equal(classifyResult("/api/china/wb-operational-sales-sync", true,
  {ok:true, complete:true, reused:true, dateTo:"2026-11-11"}, "2026-11-12", 200).state, "waiting");

await import("./docker-scheduler-runtime.test.mjs");
await import("./docker-scheduler-controls.test.mjs");
await import("./docker-scheduler-v8.test.mjs");
await import("./scheduler-resilience.test.mjs");
await import("./wb-scheduler-ad-entrypoints.test.cjs");
// The existing PR build runs this suite on a disposable Docker-capable host.
// Web image builds and developer workstations only run the process-level tests.
if (process.env.GITHUB_WORKFLOW === "Main TypeScript Check" &&
    process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted") {
  const { execFileSync } = await import("node:child_process");
  execFileSync("bash", ["scripts/docker-scheduler-smoke.sh"], {stdio:"inherit"});
}

import {diagnosticFacts,diagnosticLabel} from "../infra/scheduler/diagnostics.mjs";
const sensitive="fake-secret-DO-NOT-LOG";
const expired=diagnosticFacts({error:"HTTP 400 daily accruals token is expired. "+sensitive});
assert.equal(expired.category,"CURSOR_EXPIRED");
assert.equal(expired.providerStatus,400);
assert.ok(!JSON.stringify(expired).includes(sensitive));
assert.equal(diagnosticFacts({error:"HTTP 502",daily_sku:{error:"Performance token: HTTP 401"}}).category,"AUTH");
assert.equal(diagnosticFacts({error:"HTTP 500: /v1/analytics/stocks HTTP 429"}).category,"RATE_LIMIT");
assert.equal(diagnosticFacts({error:"HTTP 503",advertising:{provider_http_status:204}}).category,"EMPTY_RESPONSE");
assert.equal(classifyResult("/api/ozon/daily-sync",false,{ok:false,error:"HTTP 429"},"2026-11-26",500).state,"waiting");
assert.equal(classifyResult("/api/agents/ozon-finance-ads",false,{ok:false,error:"HTTP 401"},"2026-11-26",502).state,"failed");
assert.equal(classifyResult("/api/agents/wb-finance-ads-cron",false,{ok:false,error:"HTTP 204"},"2026-11-26",503).state,"waiting");
assert.ok(!diagnosticLabel(expired).includes(sensitive));
const integrationRoute=readFileSync(new URL("app/api/admin/integrations/route.ts",rootDir),"utf8");
assert.ok(integrationRoute.indexOf("await verifyIntegration(body.service,secrets)")<integrationRoute.indexOf('rpc("workspace_upsert_integration_secrets"'));
assert.match(integrationRoute,/if\(!checked.ok\)[\s\S]*?return NextResponse.json/);
console.log("PASS: normalized provider errors, no raw secret in diagnostics, pre-save validation guard");

// PostgrestBuilder returned by maybeSingle() has no abortSignal modifier.
const diagnosticsSource = readFileSync(new URL("lib/server/system-diagnostics.ts", rootDir), "utf8");
assert.doesNotMatch(diagnosticsSource, /\.(?:maybeSingle|single)\(\)\s*\.abortSignal\(/);
assert.match(diagnosticsSource, /\.abortSignal\(AbortSignal\.timeout\(2500\)\)\.maybeSingle\(\)/);

const probeSource=readFileSync(new URL("lib/integrations/probe.ts",rootDir),"utf8");
assert.match(probeSource, /INVENTORY_AND_ORDER_PROCESSING/);
assert.match(probeSource, /OFFERS_AND_CARDS_MANAGEMENT/);
assert.match(probeSource, /ALL_METHODS_READ_ONLY/);

assert.equal(diagnosticFacts({advertising:{diagnostic_code:"WB_EMPTY_RESPONSE",provider_http_status:200,provider_path:"/adv/v3/fullstats",campaign_ids:[1,2],report_from:"2026-11-12",report_to:"2026-11-26"}}).providerStatus,200);
assert.equal(diagnosticFacts({advertising:{diagnostic_code:"WB_EMPTY_RESPONSE",provider_http_status:204}}).providerStatus,204);
assert.equal(classifyResult("/api/agents/wb-finance-ads-cron",false,{ok:false,diagnostic_code:"WB_EMPTY_RESPONSE",provider_http_status:200},"2026-11-26",503).state,"waiting");
assert.equal(diagnosticFacts({diagnostic_code:"REPORT_GENERATION_FAILED",provider_http_status:200,provider_path:"/v2/reports/info/{reportId}",report_id:sensitive,provider_sub_status:"NO_DATA",error:sensitive}).context.report_id,null);
assert.equal(diagnosticFacts({diagnostic_code:"REPORT_GENERATION_FAILED",provider_http_status:200}).category,"REPORT_GENERATION_FAILED");
assert.ok(!JSON.stringify(diagnosticFacts({error:sensitive,stack:[sensitive],report_id:sensitive})).includes(sensitive));
assert.equal(classifyResult("/api/agents/yandex-finance-campaigns-cron",true,{ok:true,coverage_complete:false,failed_reports:1,diagnostic_code:"REPORT_QUEUE_FAILED"},"2026-11-26",200).state,"failed");
const promotionWorker=readFileSync(new URL("app/api/agents/yandex-finance-campaigns/worker.ts",rootDir),"utf8");
assert.match(promotionWorker,/eq\('status','failed'\)\.lte\('updated_at'/);
assert.match(promotionWorker,/keep\?'requested':'pending'/);
assert.match(runner,/claimRetry\(requested,worker,targetDay\)/);
assert.match(runner,/if \(Date\.parse\(report\.stages\[worker\]\?\.retryAt\) > now\.getTime\(\)\) continue/);
console.log("PASS: true empty HTTP status, safe report metadata, failed promotion recovery and guarded retry queue");

import {decodeWbStatsResponse} from "../infra/scheduler/diagnostics.mjs";
for(const [status,body] of [[204,""],[200,""],[200,"  "],[200,"null"]]){
 const r=decodeWbStatsResponse(status,body);assert.equal(r.httpStatus,status);assert.equal(r.empty,true);assert.equal(r.invalid,false);
}
assert.equal(decodeWbStatsResponse(200,"{").invalid,true);
assert.deepEqual(decodeWbStatsResponse(200,"[]").body,[]);
assert.equal(decodeWbStatsResponse(200,"[]").empty,false);
assert.equal(diagnosticFacts({diagnostic_code:"WB_EMPTY_RESPONSE",provider_http_status:null}).providerStatus,null);

const schedulerRunner = readFileSync(new URL("../infra/scheduler/runner.mjs", import.meta.url), "utf8");
const ozonRoute = readFileSync(new URL("../app/api/ozon/daily-sync/route.ts", import.meta.url), "utf8");
assert.equal(SCHEDULER_REQUEST_TIMEOUT_MS, 330_000);
assert.match(schedulerRunner, /AbortSignal\.timeout\(SCHEDULER_REQUEST_TIMEOUT_MS\)/);
assert.match(ozonRoute, /export const maxDuration\s*=\s*300/);

const legacyAttemptKey="2026-11-27T21:05";
const legacyCreatedAt="2026-11-27T21:14:23.525Z";
const legacyNow=Date.parse("2026-11-30T00:00:00Z");
const legacyRateLimit={
  module:"system",object_id:"/api/ozon/daily-sync",action:"system_error",result:"warning",created_at:legacyCreatedAt,
  details:{route:"/api/ozon/daily-sync",source:"scheduler",method:"GET",category:"RATE_LIMIT",
    internal_http:429,provider_http:429,provider_path:"/v1/analytics/stocks",
    first_seen:legacyCreatedAt,last_seen:legacyCreatedAt,occurrences:1,
    version:"5ef9d1b4390a15652a34633eca4d506c819b3d58"}
};
assert.equal(parseSchedulerAttemptKey(legacyAttemptKey),Date.parse("2026-11-27T21:05:00Z"));
assert.ok((WINDOWS.ozon.end-HANDOFF_BUFFER_MINUTES-WINDOWS.ozon.start)*60*1000+SCHEDULER_REQUEST_TIMEOUT_MS<LEGACY_OZON_EVIDENCE_WINDOW_MS);
assert.equal(parseSchedulerAttemptKey("2026-02-31T21:05"),null);
assert.deepEqual(classifyLegacyOzonRateLimit([legacyRateLimit],legacyAttemptKey,legacyNow),{state:"waiting",retryAt:null});
assert.equal(classifyLegacyOzonRateLimit([legacyRateLimit,legacyRateLimit],legacyAttemptKey,legacyNow),null);
assert.equal(classifyLegacyOzonRateLimit([{...legacyRateLimit,created_at:new Date(Date.parse(legacyAttemptKey+":00Z")+LEGACY_OZON_EVIDENCE_WINDOW_MS).toISOString()}],legacyAttemptKey,legacyNow),null);
assert.equal(classifyLegacyOzonRateLimit([{...legacyRateLimit,created_at:"2026-11-27T21:04:59.999Z"}],legacyAttemptKey,legacyNow),null);
assert.equal(classifyLegacyOzonRateLimit([legacyRateLimit],legacyAttemptKey,Date.parse(legacyCreatedAt)-1),null);
for(const details of [
  {...legacyRateLimit.details,source:"manual"},
  {...legacyRateLimit.details,method:"POST"},
  {...legacyRateLimit.details,category:"AUTH"},
  {...legacyRateLimit.details,internal_http:500},
  {...legacyRateLimit.details,provider_http:200},
  {...legacyRateLimit.details,provider_path:"/v1/finance/accrual/by-day"},
  {...legacyRateLimit.details,occurrences:2},
  {...legacyRateLimit.details,target_day:"2026-11-27"},
  {...legacyRateLimit.details,attempt_key:legacyAttemptKey},
  {...legacyRateLimit.details,last_seen:"2026-11-27T21:15:00.000Z"}
]) assert.equal(classifyLegacyOzonRateLimit([{...legacyRateLimit,details}],legacyAttemptKey,legacyNow),null);
for(const row of [{...legacyRateLimit,result:"error"},{...legacyRateLimit,action:"system_recovered"},{...legacyRateLimit,object_id:"/api/ozon-sync-state"}])
  assert.equal(classifyLegacyOzonRateLimit([row],legacyAttemptKey,legacyNow),null);
const withRetry={...legacyRateLimit,details:{...legacyRateLimit.details,retry_at:"2026-11-30T01:00:00Z"}};
assert.deepEqual(classifyLegacyOzonRateLimit([withRetry],legacyAttemptKey,legacyNow),{state:"waiting",retryAt:"2026-11-30T01:00:00.000Z"});
console.log("PASS: legacy Ozon 429 reconciliation is unique, bounded, and fail-closed");

const unresolvedKey="2026-11-19T21:05",checkNow=new Date("2026-11-20T01:00:00Z");
const unresolvedOzon={[unresolvedKey]:["/api/ozon/daily-sync",UNCONFIRMED_ATTEMPT]};
assert.deepEqual(queueSafety(unresolvedOzon,checkNow),{ozonSlots:[unresolvedKey],blocked:false});
assert.deepEqual(queueSafety(unresolvedOzon,new Date("2026-11-21T01:00:00Z")),{ozonSlots:[unresolvedKey],blocked:false});
assert.equal(queueSafety({"2026-11-19T23:00":["/api/wb/daily-sync",UNCONFIRMED_ATTEMPT]},checkNow).blocked,true);
assert.equal(queueSafety({[unresolvedKey]:[UNCONFIRMED_ATTEMPT]},checkNow).blocked,true);
assert.equal(queueSafety({[unresolvedKey]:["/api/ozon/daily-sync",UNCONFIRMED_ATTEMPT,UNCONFIRMED_ATTEMPT]},checkNow).blocked,true);
console.log("PASS: Ozon-only quarantine, persistent evidence requirement, other unknown outcomes fail closed");


{
 const {retryPolicy,supportNext,supportUpdate,supportCompleted,supportRetryAt,maxRetryAt}=await import("../infra/scheduler/status.mjs");
 const now=Date.parse("2026-12-07T01:51:42Z");
 let policy=null;
 for(let i=0;i<3;i++)policy=retryPolicy(policy,{advertising:{processed:580,total:580,unconfirmed:359,retryAt:new Date(now+i*900000).toISOString()}},"waiting",now+i*900000,"WB_EMPTY_RESPONSE");
 assert.equal(policy.unchanged,3);assert.equal(policy.deferred,true);
 assert.equal(Date.parse(policy.nextAt),now+2*900000+7200000);
 policy=retryPolicy(policy,{advertising:{processed:580,total:580,unconfirmed:358}},"waiting",now+3*900000,"WB_EMPTY_RESPONSE");
 assert.equal(policy.unchanged,1);assert.equal(policy.deferred,false);
 assert.equal(retryPolicy(policy,{},"complete",now,"UNCONFIRMED"),null);
 assert.equal(maxRetryAt("2026-12-07T02:00:00Z","2026-12-07T03:00:00Z"),"2026-12-07T03:00:00.000Z");
 const stage={};
 assert.equal(supportNext(stage,now),"mapping");
 supportUpdate(stage,{performed_component:"mapping",results:{mapping:{ok:true,status:"no_missing_skus"}}},now);
 assert.deepEqual(supportCompleted(stage),["mapping"]);
 assert.equal(supportNext(stage,now),"transit");
 supportUpdate(stage,{performed_component:"transit",results:{transit:{ok:false,status:"waiting",retryAt:new Date(now+3600000).toISOString()}}},now);
 assert.equal(supportNext(stage,now),"crossdock");
 supportUpdate(stage,{performed_component:"crossdock",results:{crossdock:{ok:true,status:"complete"}}},now);
 assert.equal(supportNext(stage,now),null);
 assert.equal(supportRetryAt(stage,now),new Date(now+3600000).toISOString());
 assert.equal(supportNext(stage,now+3600000),"transit");
 const route="/api/agents/wb-finance-cron";
 assert.equal(classifyResult(route,true,{ok:true,advertising_separate:true,finance:{ok:true,status:"complete",to:"2026-12-06"},auxiliary:{orders:{ok:true,complete:true},storage:{ok:true},advertising:{ok:false}},finance_coverage_complete:true,storage_coverage_complete:true,ads_coverage_complete:false},"2026-12-06",200).state,"complete");
 assert.equal(classifyResult("/api/agents/ozon-finance-ads",false,{scheduler_v2:true,daily_sku:{ok:true},coverage_complete:false,history_missing_days:4,diagnostic_code:"RATE_LIMIT",provider_http_status:429},"2026-12-06",429).state,"waiting");
}
