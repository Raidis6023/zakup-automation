const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const http = require("node:http");
const ts = require("typescript");
const routes = require("../lib/api-usage/routes.json");
const watched = require("../lib/api-usage/watch.json");
require.extensions[".ts"] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, file);
const { observe, readHttpReport } = require("../lib/api-usage/http.ts");

test("WB probes removed, 58 reviewed endpoints preserved, admin check precedes read", () => {
  for (const name of ["procurement-test", "procurement-summary-test"]) {
    assert.equal(routes["/api/wb/" + name], undefined);
    assert.ok(!fs.existsSync("app/api/wb/" + name + "/route.ts"));
  }
  assert.equal(Object.keys(watched).length, 58);
  for (const path of Object.keys(watched)) assert.ok(routes[path], path);
  const source = fs.readFileSync("app/api/admin/usage/route.ts", "utf8");
  assert.match(source, /if\(!session\?\.admin\)return denied\(\);[\s\S]*?return json\(await readHttpReport/);
});

test("Real HTTP responses aggregate once, across midnight and restarts, without request data", async t => {
  const dir = fs.mkdtempSync(join(tmpdir(), "panda-http-"));
  let now = Date.parse("2026-12-22T16:59:20Z");
  const server = http.createServer((req, res) => {
    if (req.url === "/api/admin/usage") return res.destroy();
    res.writeHead(req.method === "POST" ? 403 : 200).end("private-payload");
  });
  let observer;
  t.after(async () => {
    await observer?.stop();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const request = (path, method = "GET", headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: server.address().port, path, method, headers }, res => {
      res.on("end", () => resolve(res.statusCode));
      res.resume();
    });
    req.on("error", reject);
    req.end(method === "POST" ? "private-post" : undefined);
  });
  const path = "/api/ved-orders/private-order/excel-photo/private-item?key=private-key";
  const pattern = "/api/ved-orders/[id]/excel-photo/[itemId]";
  const row = (data, method) => data.rows.find(r => r.path === pattern && r.method === method);
  assert.equal((await readHttpReport(dir, 1, now)).observed, 0);
  observer = observe(dir, () => now);
  await observer.flush();
  assert.equal(await request(path, "GET", { "sec-fetch-site": "same-origin", Cookie: "private-cookie" }), 200);
  assert.equal(await request(path, "POST", { "x-panda-scheduler-engine": "private-engine", Authorization: "private-auth" }), 403);
  await request("/api/private-unknown");
  await request(path, "PATCH");
  await assert.rejects(request("/api/admin/usage"), { code: "ECONNRESET" });
  await observer.stop();
  const first = await readHttpReport(dir, 1, now);
  assert.equal(first.live, true);
  assert.equal(first.rows.reduce((sum, item) => sum + item.calls, 0), 3);
  assert.deepEqual(row(first, "GET").sources, { "Браузер": 1 });
  assert.deepEqual(row(first, "POST").statuses, { "403": 1 });
  assert.equal(row(first, "POST").errors, 1);
  assert.deepEqual(row(first, "POST").sources, { "Планировщик": 1 });
  assert.equal(first.rows.find(r => r.path === "/api/admin/usage" && r.method === "GET").statuses["Обрыв"], 1);
  assert.equal((await readHttpReport(dir, 7, now + 100000)).live, false);

  observer = observe(dir, () => now);
  await observer.flush();
  await request(path);
  now += 60000;
  await request(path);
  await observer.stop();
  assert.equal(row(await readHttpReport(dir, 1, now), "GET").calls, 1);
  const week = await readHttpReport(dir, 7, now);
  assert.equal(row(week, "GET").calls, 3);
  assert.equal(week.observed, 2);
  assert.ok(week.missing > 0);
  const folder = join(dir, "http-v1");
  for (const name of fs.readdirSync(folder)) {
    assert.doesNotMatch(fs.readFileSync(join(folder, name), "utf8"), /private-|127\.0\.0\.1/);
  }
  now += 90 * 86400000;
  observer = observe(dir, () => now);
  await observer.stop();
  assert.equal(fs.readdirSync(folder).length, 1);
});
