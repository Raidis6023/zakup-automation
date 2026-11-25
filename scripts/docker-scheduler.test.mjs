import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDailySchedule, parseSchedule, validateJobs, minuteKey, dueJobs, workerKey } from "../infra/scheduler/schedule.mjs";

const original = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons;
const migrated = JSON.parse(readFileSync(new URL("../infra/scheduler/jobs.json", import.meta.url), "utf8"));
assert.equal(original.length, 20);
assert.deepEqual(migrated, original, "Schedule must match source before the switch");
const recovery = JSON.parse(readFileSync(new URL("../infra/scheduler/recovery-jobs.json", import.meta.url), "utf8"));
assert.deepEqual(recovery, [
  {path:"/api/agents/ozon-finance-ads",schedule:"*/5 * * * *"},
  {path:"/api/agents/yandex-finance-cron",schedule:"*/10 * * * *"},
  {path:"/api/agents/yandex-finance-campaigns-cron",schedule:"5-59/10 * * * *"},
]);
const jobs = validateJobs([...migrated, ...recovery]);
assert.equal(jobs.length, 23);
assert.deepEqual(parseSchedule("*/5 * * * *"), {kind:"every-minutes",step:5,offset:0});
assert.deepEqual(parseSchedule("5-59/10 * * * *"), {kind:"every-minutes",step:10,offset:5});
assert.deepEqual(parseDailySchedule("0 22 * * *"), { minute: 0, hour: 22 });
assert.throws(() => parseDailySchedule("* * * * *"));
assert.throws(() => parseDailySchedule("60 22 * * *"));
assert.throws(() => validateJobs([...migrated, migrated[0]]));
assert.equal(minuteKey(new Date("2026-11-19T22:00:30Z")), "2026-11-19T22:00");
assert.deepEqual(dueJobs(jobs, new Date("2026-11-19T22:00:00Z")).map(x => x.path),
  ["/api/ozon/daily-sync", "/api/agents/ozon-finance-ads", "/api/agents/yandex-finance-cron"]);
assert.deepEqual(dueJobs(jobs, new Date("2026-11-19T00:00:00Z")).map(x => x.path),
  ["/api/yandex/daily-sync", "/api/agents/ozon-finance-ads", "/api/agents/yandex-finance-cron"]);
assert.deepEqual(dueJobs(jobs, new Date("2026-11-19T00:05:00Z")).map(x => x.path),
  ["/api/agents/ozon-finance-ads", "/api/agents/yandex-finance-campaigns-cron"]);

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
assert.match(schedulerOverlay, /compose\.local\.yaml -f compose\.scheduler\.yaml/);
assert.match(schedulerOverlay, /up -d panda-scheduler/);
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
assert.match(runner, /ledger\[key\]\?\.some\(path => workerKey\(path\) === worker\)/);
assert.match(runner, /running\.delete\(workerKey\(job\.path\)\)/);
console.log("PASS: 20 daily + 3 recovery UTC schedules, protected GET routes and shared local network");
