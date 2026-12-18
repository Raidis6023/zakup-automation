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
import { initialControl, parseSavedControl, parseControlReply } from "../infra/scheduler/control.mjs";

const runner = fileURLToPath(new URL("../infra/scheduler/runner.mjs", import.meta.url));
const state = await mkdtemp(join(tmpdir(), "panda-controls-"));
const secret = randomBytes(32).toString("hex");
const reportFile = join(state, "marketplace-status.json"), ledgerFile = join(state, "ledger.json");
const controlFile = join(state, "control.json"), clock = join(state, "clock");
const plan = "/api/agents/ozon-finance-plan", finance = "/api/agents/ozon-finance-cron", wb = "/api/wb/daily-sync";
const yandexAds = "/api/agents/yandex-finance-campaigns-cron";
const targetDay = "2026-11-26";
const dispatched = [], acknowledgements = [], claims = [];
let command = null, requests = [], protocol = 1, channelStatus = 200, allowClaim = true;
let holdControl = false, holdClaim = false, heldControl, heldClaim;
let child, closed, held, logs = "";

const server = createServer((req, res) => {
  assert.equal(req.headers.authorization, "Bearer " + secret);
  if (req.url === "/api/internal/scheduler-diagnostics") {
    if (req.method === "GET") {
      const finish = () => {
        res.writeHead(channelStatus, {"Content-Type":"application/json"});
        res.end(JSON.stringify({ok:channelStatus===200,controlProtocol:protocol,control:command,requests}));
      };
      if(holdControl)heldControl=finish;else finish();
      return;
    }
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      assert.ok(!raw.includes(secret));
      const payload = JSON.parse(raw);
      const finish = () => {
        let ok = true;
        if (payload.action === "ack_control") {
          acknowledgements.push(payload);
          if (command?.id === payload.id) command.acknowledged = true;
        } else if (payload.action === "claim_retry") {
          claims.push(payload);
          ok = allowClaim && requests.some(r => r.id === payload.id && r.route === payload.route && r.targetDay === payload.targetDay);
          if (ok) requests = requests.filter(r => r.id !== payload.id);
        } else if (payload.state === "complete") {
          requests = requests.filter(r => r.route !== payload.route);
        }
        res.writeHead(ok ? 200 : 409, {"Content-Type":"application/json"});
        res.end(JSON.stringify({ok}));
      };
      if(payload.action==="claim_retry" && holdClaim)heldClaim=finish;else finish();
    });
    return;
  }
  assert.ok([plan,finance,wb,yandexAds].includes(req.url), "fixture must never reach an external provider");
  assert.match(req.headers["x-panda-scheduler-attempt"], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  dispatched.push(req.url);
  assert.ok(!held, "at most one marketplace HTTP request may be active");
  held = res;
});
async function until(fn) {
  for (let i=0; i<500; i++) {
    if (await fn()) return;
    await sleep(20);
  }
  throw Error("Timed out waiting for scheduler control fixture: " + logs.slice(-1000));
}
async function setClock(value) {
  await writeFile(clock + ".tmp", value);
  await replaceClock(clock + ".tmp", clock);
}
const readReport = async () => JSON.parse(await readFile(reportFile, "utf8"));
const readLedger = async () => JSON.parse(await readFile(ledgerFile, "utf8"));
function sendCommand(id, action) {
  command = {id,action,requestedAt:"2026-11-27T01:00:00Z",acknowledged:false};
}
function reply(status, body, headers = {}) {
  assert.ok(held);
  const response = held;
  held = null;
  response.writeHead(status, {"Content-Type":"application/json", ...headers});
  response.end(JSON.stringify(body));
}
async function start() {
  child = spawn(process.execPath, ["--import", pathToFileURL(join(state,"fixture.mjs")).href, runner], {
    env:{PATH:process.env.PATH,INTERNAL_APP_URL:"http://panda-web:3000",SCHEDULER_ENABLED:"CUTOVER_CONFIRMED",
      CRON_SECRET_FILE:join(state,"secret"),SCHEDULER_STATE_DIR:state},
    stdio:testStdio,
  });
  closed = once(child, "close");
  for (const stream of [child.stdout,child.stderr]) stream.on("data", data => { logs += data; });
}
async function stop() {
  stopRunner(child);
  assert.equal((await closed)[0], 0);
}
function pendingReport(routes, day = "2026-11-27") {
  const report = createStatus(day);
  for (const [route, row] of Object.entries(report.stages)) row.state = routes.includes(route) ? "pending" : "complete";
  return report;
}

try {
  assert.deepEqual(parseSavedControl(initialControl()), initialControl());
  assert.throws(() => parseSavedControl({...initialControl(),paused:true}));
  assert.throws(() => parseControlReply({ok:true,requests:[],control:null}));
  assert.throws(() => parseControlReply({ok:true,controlProtocol:1,control:null,requests:[{id:"1",route:"/api/untrusted",targetDay}]}));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const mockOrigin = "http://127.0.0.1:" + server.address().port;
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
  await writeFile(join(state,"secret"), secret, {mode:0o600});
  await setClock("2026-11-27T01:00:00Z");
  await writeFile(reportFile, JSON.stringify(pendingReport([plan,finance])));
  requests = [{id:"101",route:finance,targetDay}];
  sendCommand("9007199254740993", "pause");
  await start();
  await until(async () => (await readReport()).control?.lastCommandId === command.id);
  assert.equal((await readReport()).control.paused, true);
  assert.deepEqual((await readReport()).queuedRoutes, [finance]);
  assert.equal(JSON.parse(await readFile(controlFile)).paused, true);
  await sleep(120);
  assert.equal(dispatched.length, 0, "a persisted pause prevents dispatch");

  sendCommand("9007199254740994", "start_all");
  await until(() => dispatched.length === 1);
  assert.equal(dispatched[0], plan, "finance priority cannot bypass its planning dependency");
  sendCommand("9007199254740995", "pause");
  await setClock("2026-11-27T01:02:00Z");
  await until(async () => {
    const r = await readReport();
    return r.control.lastCommandId === command.id && r.checkedAt === "2026-11-27T01:02:00.000Z";
  });
  assert.equal((await readReport()).stages[plan].state, "running");
  assert.ok(held, "pause does not abort an active HTTP request");
  reply(200, {ok:true});
  await until(async () => (await readReport()).stages[plan].state === "complete");
  await sleep(120);
  assert.equal(dispatched.length, 1, "pause prevents the next stage after active work drains");
  await stop();

  command = null;
  await setClock("2026-11-27T01:03:00Z");
  await start();
  await until(async () => (await readReport()).control?.available && (await readReport()).checkedAt === "2026-11-27T01:03:00.000Z");
  assert.equal((await readReport()).control.paused, true, "restart and an empty command response retain the durable pause");
  sendCommand("9007199254740994", "resume");
  await sleep(120);
  assert.equal((await readReport()).control.paused, true, "an older command cannot undo a newer pause");
  sendCommand("9007199254740995", "resume");
  await until(async () => (await readReport()).control.available === false);
  assert.equal(dispatched.length, 1, "changing a previously applied command fails closed");

  sendCommand("9007199254740996", "resume");
  allowClaim = false;
  await until(() => claims.length > 0);
  await sleep(120);
  assert.equal(dispatched.length, 1, "a refused claim must not dispatch the requested stage");
  assert.ok(!Object.values(await readLedger()).flat().includes(UNCONFIRMED_ATTEMPT), "a refused claim must not leave a false uncertainty marker");
  allowClaim = true;
  await until(() => dispatched.length === 2);
  assert.equal(dispatched[1], finance);
  reply(429, {ok:false}, {"Retry-After":"3600"});
  await until(async () => (await readReport()).stages[finance].state === "waiting");
  requests = [{id:"102",route:finance,targetDay}];
  sendCommand("9007199254740997", "start_all");
  await setClock("2026-11-27T01:23:00Z");
  await until(async () => (await readReport()).control.lastCommandId === command.id);
  await sleep(120);
  assert.equal(dispatched.length, 2, "start must honor the provider cooldown even after the 15-minute recovery interval");
  await setClock("2026-11-27T02:04:00Z");
  await until(() => dispatched.length === 3);
  reply(200, {ok:true,coverage_complete:true,phase:"import",remaining_days:0});
  await until(async () => (await readReport()).stages[finance].state === "complete");
  requests = [{id:"103",route:finance,targetDay}];
  await setClock("2026-11-27T02:24:00Z");
  await sleep(120);
  assert.equal(dispatched.length, 3, "a repeated request cannot replay a completed stage");
  await stop();

  requests = [];
  await writeFile(reportFile, JSON.stringify(pendingReport([wb])));
  channelStatus = 503;
  await start();
  await until(async () => (await readReport()).control?.available === false);
  await sleep(120);
  assert.equal(dispatched.length, 3, "control outage prevents fresh automatic dispatch");
  channelStatus = 200;
  protocol = 0;
  await sleep(120);
  assert.equal(dispatched.length, 3, "an older web protocol cannot silently bypass control");
  protocol = 1;
  await until(() => dispatched.length === 4);
  assert.equal(dispatched[3], wb);
  reply(200, {ok:true,dataSync:{ok:true}});
  await until(async () => (await readReport()).stages[wb].state === "complete");
  await stop();

  await writeFile(reportFile, JSON.stringify(pendingReport([wb])));
  const unknown = {"2026-11-27T02:24":[wb,UNCONFIRMED_ATTEMPT]};
  await writeFile(ledgerFile, JSON.stringify(unknown));
  sendCommand("9007199254740998", "start_all");
  await start();
  await until(async () => (await readReport()).quarantinedLanes?.includes("wildberries_core"));
  assert.equal((await readReport()).blocked,false,"one lost response isolates only its lane");
  assert.equal((await readReport()).control.paused, false);
  await sleep(120);
  assert.equal(dispatched.length, 4, "start does not clear an unconfirmed request");
  assert.deepEqual(await readLedger(), unknown);
  sendCommand("9007199254740999", "pause");
  await until(async () => (await readReport()).control.lastCommandId === command.id);
  await setClock("2026-11-27T21:05:00Z");
  await until(async () => (await readReport()).day === "2026-11-28");
  assert.equal((await readReport()).control.paused, true, "daily rollover retains the pause");
  assert.equal(dispatched.length, 4);
  await stop();

  // SIGTERM received while the control read is in flight must not start work
  // after that awaited response is released.
  await setClock("2026-11-28T01:00:00Z");
  await writeFile(reportFile, JSON.stringify(pendingReport([wb],"2026-11-28")));
  sendCommand("9007199254741000", "resume");
  requests = [{id:"104",route:wb,targetDay:"2026-11-27"}];
  holdControl = true;
  await start();
  await until(() => !!heldControl);
  stopRunner(child);
  await sleep(30);
  heldControl(); heldControl = null; holdControl = false;
  assert.equal((await closed)[0], 0);
  assert.equal(dispatched.length, 4, "drain during a control read prevents dispatch");
  assert.deepEqual(await readLedger(), unknown, "control drain never reserves a new ledger slot");

  // The same shutdown race exists later, while claiming a pending stage.
  await writeFile(reportFile, JSON.stringify(pendingReport([plan],"2026-11-28")));
  requests=[{id:"104",route:plan,targetDay:"2026-11-27"}];
  holdClaim = true;
  await start();
  await until(() => !!heldClaim);
  stopRunner(child);
  await sleep(30);
  heldClaim(); heldClaim = null; holdClaim = false;
  assert.equal((await closed)[0], 0);
  assert.equal(dispatched.length, 4, "drain during a claim prevents dispatch");
  assert.deepEqual(await readLedger(), unknown, "a drained claim must not create an uncertainty marker");

  // An HTTP claim can finish after the six-minute morning handoff begins.
  // Re-evaluate the live schedule instead of using the pre-await timestamp.
  await setClock("2026-11-29T00:53:59Z");
  await writeFile(reportFile, JSON.stringify(pendingReport([plan],"2026-11-29")));
  requests = [{id:"105",route:plan,targetDay:"2026-11-28"}];
  holdClaim = true;
  await start();
  await until(() => !!heldClaim);
  await setClock("2026-11-29T00:54:01Z");
  heldClaim(); heldClaim = null; holdClaim = false;
  await until(async () => (await readReport()).checkedAt === "2026-11-29T00:54:01.000Z");
  await sleep(120);
  assert.equal(dispatched.length, 4, "a delayed claim cannot dispatch inside the common morning handoff buffer");
  assert.deepEqual(await readLedger(), unknown);
  await stop();

  // A loaded report with a missing expense stays terminal across restarts.
  const sample = {report_day:"2026-11-23",offer_id:"Тестовый артикул 22",row:22};
  requests = [];
  await writeFile(ledgerFile, "{}");
  await writeFile(reportFile, JSON.stringify(pendingReport([yandexAds],"2026-11-29")));
  await setClock("2026-11-29T02:00:00Z");
  await start();
  await until(() => dispatched.length === 5);
  assert.equal(dispatched[4], yandexAds);
  reply(200, {ok:true,coverage_complete:true,warning_reports:1,report_warning:sample});
  await until(async () => (await readReport()).stages[yandexAds].state === "complete");
  await stop();
  await setClock("2026-11-29T02:16:00Z");
  await start();
  await until(async () => (await readReport()).checkedAt === "2026-11-29T02:16:00.000Z");
  assert.deepEqual((await readReport()).stages[yandexAds].warning,{reports:1,...sample});
  assert.equal(dispatched.length,5);
  await stop();

  await writeFile(controlFile, "[]");
  await start();
  assert.notEqual((await closed)[0], 0, "a corrupt persisted control state must fail closed");
  assert.equal(dispatched.length, 5);
  assert.ok(acknowledgements.some(x => x.id === "9007199254740995" && x.command === "pause"));
  for (const value of [logs, await readFile(reportFile,"utf8")]) assert.ok(!value.includes(secret));
  console.log("PASS: scheduler pause during work, live heartbeat, durable restart/rollover, ordered commands, resume, claim refusal, cooldown, dependency, offline protocol, unknown outcomes, drain races and live handoff boundary");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await closed; }
  server.closeAllConnections();
  server.close();
  await rm(state, {recursive:true,force:true});
}
