import {testStdio,stopRunner,windowsFixture,replaceClock} from "./scheduler-test-platform.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath,pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { createStatus } from "../infra/scheduler/status.mjs";
import { UNCONFIRMED_ATTEMPT } from "../infra/scheduler/schedule.mjs";

const runner = fileURLToPath(new URL("../infra/scheduler/runner.mjs", import.meta.url));
const state = await mkdtemp(join(tmpdir(), "panda-scheduler-"));
const secret = randomBytes(32).toString("hex");
const reportFile = join(state, "marketplace-status.json");
const ledgerFile = join(state, "ledger.json");
const clock = join(state, "clock");
const path = "/api/ozon/daily-sync";
const requests = [];
let child, closed, logs = "", held, legacyReconciliation = false;
const server = createServer((req, res) => {
  if(req.url==="/api/internal/scheduler-diagnostics"){
    if(req.method==="GET"){assert.equal(req.headers.authorization,"Bearer "+secret);res.writeHead(200,{"Content-Type":"application/json"});res.end('{"ok":true,"requests":[],"controlProtocol":1,"control":null}');return;}
    assert.equal(req.method,"POST");
    assert.equal(req.headers.authorization,"Bearer "+secret);
    let body="";req.on("data",chunk=>body+=chunk);req.on("end",()=>{
      assert.ok(!body.includes(secret),"diagnostics must not include provider secrets");
      const payload=JSON.parse(body);
      assert.equal(payload.route,path);
      const result=payload.action==="reconcile_ozon"&&legacyReconciliation
        ? {ok:true,verified:true,state:"waiting",retryAt:null,evidence:"legacy_system_error"}
        : {ok:true};
      res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(result));
    });return;
  }
  requests.push(req.url);
  assert.equal(req.url, path);
  assert.equal(req.headers.authorization, "Bearer " + secret);
  held = res;
});
async function until(fn) {
  for (let i=0; i<300; i++) {
    if (await fn()) return;
    await sleep(20);
  }
  throw Error("Timed out waiting for fixture");
}
async function setClock(value) {
  await writeFile(clock + ".tmp",value);
  await replaceClock(clock + ".tmp",clock);
}
async function row() { return JSON.parse(await readFile(reportFile)).stages[path]; }
function reply(status, body, headers = {}) {
  held.writeHead(status, {"Content-Type":"application/json", ...headers});
  held.end(JSON.stringify(body));
}
async function start() {
  child = spawn(process.execPath, ["--import", pathToFileURL(join(state,"fixture.mjs")).href, runner], {
    env: {PATH:process.env.PATH, INTERNAL_APP_URL:"http://panda-web:3000", SCHEDULER_ENABLED:"CUTOVER_CONFIRMED",
      CRON_SECRET_FILE:join(state,"secret"), SCHEDULER_STATE_DIR:state},
    stdio:testStdio,
  });
  closed = once(child,"close");
  for (const stream of [child.stdout,child.stderr]) stream.on("data",data=>{logs+=data;});
}
try {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const mockOrigin = "http://127.0.0.1:" + server.address().port;
  // Only the child uses this clock and loopback transport. No production overrides.
  await writeFile(join(state,"fixture.mjs"), windowsFixture+`
    import { readFileSync } from 'node:fs';
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [Date.now()])); }
      static now() { return RealDate.parse(readFileSync(${JSON.stringify(clock)},'utf8')); }
    };
    const nativeFetch = fetch;
    globalThis.fetch = (url, init) => {
      if (new URL(url).origin !== 'http://panda-web:3000') throw Error('Unexpected host');
      return nativeFetch(${JSON.stringify(mockOrigin)} + new URL(url).pathname, init);
    };
    const interval = setInterval;
    globalThis.setInterval = (fn, ms) => interval(fn, ms === 10000 ? 30 : ms);
  `);
  await writeFile(join(state,"secret"),secret,{mode:0o600});
  const now = "2026-11-27T01:00:00Z";
  await setClock(now);
  const report = createStatus("2026-11-27");
  for (const s of Object.values(report.stages)) s.state="complete";
  report.stages[path].state="pending";
  await writeFile(reportFile,JSON.stringify(report));
  await start();
  await until(()=>requests.length===1);
  await sleep(120);
  assert.equal(requests.length,1);
  assert.ok(Object.values(JSON.parse(await readFile(ledgerFile))).flat().includes(UNCONFIRMED_ATTEMPT));
  reply(429,{ok:false,error:secret},{"Retry-After":"3600"});
  await until(async()=>(await row()).state==="waiting");
  stopRunner(child);
  assert.equal((await closed)[0],0);
  await setClock("2026-11-27T01:20:00Z");
  await start();
  await until(async()=>JSON.parse(await readFile(reportFile)).checkedAt.startsWith("2026-11-27T01:20"));
  await sleep(120);
  assert.equal(requests.length,1,"restart must honor Retry-After beyond 15 minutes");
  await setClock("2026-11-27T02:01:00Z");
  await until(()=>requests.length===2);
  stopRunner(child);
  await sleep(120);
  assert.equal(child.exitCode,null,"SIGTERM must drain the active request");
  reply(200,{ok:true,writes_to_database:true,replenishment:{succeeded:true}});
  assert.equal((await closed)[0],0);
  assert.equal((await row()).state,"complete");
  assert.ok(!Object.values(JSON.parse(await readFile(ledgerFile))).flat().includes(UNCONFIRMED_ATTEMPT));
  await setClock("2026-11-27T03:00:00Z");
  await start();
  await until(async()=>JSON.parse(await readFile(reportFile)).checkedAt.startsWith("2026-11-27T03:00"));
  await sleep(120);
  assert.equal(requests.length,2,"completed stages must survive restart");
  stopRunner(child); await closed;

  // Abrupt death after dispatch, before any response reached the scheduler.
  await writeFile(reportFile,JSON.stringify(report));
  await start();
  await until(()=>requests.length===3);
  child.kill("SIGKILL"); await closed;
  await start();
  await until(async()=>JSON.parse(await readFile(reportFile)).quarantined?.includes("ozon"));
  assert.equal(JSON.parse(await readFile(reportFile)).blocked,false,"Ozon does not globally block independent tasks");
  await sleep(120);
  assert.equal(requests.length,3,"unknown outcome must not be replayed");
  assert.equal((await row()).state,"failed");
  stopRunner(child); await closed;

  // A single legacy 429 receipt can release only the Ozon quarantine, not replay the old request.
  legacyReconciliation=true;
  await start();
  await until(async()=>{
    const [savedReport,savedLedger]=await Promise.all([readFile(reportFile,"utf8"),readFile(ledgerFile,"utf8")]);
    const status=JSON.parse(savedReport),ledger=JSON.parse(savedLedger);
    return status.stages[path].state==="waiting"&&!status.quarantined?.includes("ozon")&&
      !Object.values(ledger).flat().includes(UNCONFIRMED_ATTEMPT);
  });
  assert.equal(requests.length,3,"legacy reconciliation must not replay Ozon");
  assert.ok(logs.includes('"event":"ozon_attempt_reconciled"'));
  stopRunner(child); await closed;

  await writeFile(ledgerFile,"[]");
  await start();
  assert.notEqual((await closed)[0],0,"invalid ledger must fail closed");
  assert.equal(requests.length,3);
  for (const text of [logs, await readFile(reportFile,"utf8")]) assert.ok(!text.includes(secret));
  console.log("PASS: HTTP 429, persisted cooldown, drain, restart, SIGKILL, corrupt ledger and secret-free output");
} finally {
  if (child && child.exitCode===null && child.signalCode===null) {child.kill("SIGKILL"); await closed;}
  server.closeAllConnections();
  server.close();
  await rm(state,{recursive:true,force:true});
}
