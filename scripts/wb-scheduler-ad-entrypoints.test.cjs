const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { NextRequest } = require("next/server");

// Exercise the real HTTP handlers with local stand-ins for the finance DB and
// the shared advertising worker. No tokens or marketplace requests are used.
function fixture(route) {
  const calls = [], tables=[];
  const db = {
    from(table) {
      tables.push(table);
      if (table === "app_user_access") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
          data: { admin_level: "admin", is_blocked: false },
        }) }) }) };
      }
      const q={select:()=>q,gte:()=>q,lte:()=>q,gt:()=>q,then:(resolve,reject)=>Promise.resolve({data:[]}).then(resolve,reject)};return q;
    },
  };
  function stub(name) {
    if (name.endsWith("/wb-finance-aux-sync/route")) {
      return { async runAuxiliarySync(scope, scheduled = false) {
        calls.push({ scope, scheduled });
        return { ok: true };
      } };
    }
    if (name.endsWith("/supabase/admin")) return { createAdminClient: () => db };
    if (name.endsWith("/supabase/server")) return { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: "operator" } } }) },
    }) };
    // Stop the unrelated financial download before it can contact WB.
    if (name.endsWith("/integrations/secrets")) return { getIntegrationSecret: async () => null };
    if (name.endsWith("/november-finance-recovery")) return {};
    if (name.endsWith("/operation-guard")) return {exclusiveOperation:async(_,fn)=>fn()};
    if (name.endsWith("/finance-cursor.mjs")) return require("../lib/wb/finance-cursor.mjs");
    return require(name);
  }
  const filename = path.resolve(__dirname, "../app/api/agents", route, "route.ts");
  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const moduleValue = { exports: {} };
  new Function("require", "module", "exports", "process", source)(
    stub, moduleValue, moduleValue.exports, { env: { CRON_SECRET: "local-fixture" } },
  );
  const request = (method, headers) => new NextRequest("http://localhost/api/agents/" + route, { method, headers });
  return { handlers: moduleValue.exports, calls, request, tables };
}

for (const [route, scope] of [["wb-finance-cron", "all"], ["wb-finance-ads-cron", "ads"]]) {
  test(route + " enables scheduled retries only for an authenticated scheduler attempt", async () => {
    const f = fixture(route);
    const attempt = { "X-Panda-Scheduler-Attempt": "2026-12-04T03:37" };
    const auth = { authorization: "Bearer local-fixture" };
    assert.equal((await f.handlers.GET(f.request("GET", attempt))).status, 401);
    assert.equal(f.calls.length, 0);
    await f.handlers.GET(f.request("GET", auth));
    await f.handlers.GET(f.request("GET", { ...auth, ...attempt }));
    assert.deepEqual(f.calls, [{ scope, scheduled: false }, { scope:scope==="all"?"core":scope, scheduled: true }]);
  });
}

test("manual WB finance POST keeps the usual advertising worker even with a scheduler header", async () => {
  const f = fixture("wb-finance-cron");
  await f.handlers.POST(f.request("POST", { "X-Panda-Scheduler-Attempt": "2026-12-04T03:37" }));
  assert.deepEqual(f.calls, [{ scope: "all", scheduled: false }]);
});


test("scheduled core finance never reads advertising coverage",async()=>{
 const f=fixture("wb-finance-cron");
 await f.handlers.GET(f.request("GET",{authorization:"Bearer local-fixture","X-Panda-Scheduler-Attempt":"2026-12-04T03:37"}));
 assert.ok(f.tables.includes("wb_finance_daily_snapshots"));
 assert.ok(!f.tables.includes("wb_finance_ad_snapshots"));
});
