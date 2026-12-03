"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const actor = "abcdef01-1234-4123-8123-123456789abc";
const active = {
  admin_level: "none", system_role: "manager", category_marketplace: null,
  is_blocked: false, must_change_password: false,
};
const routes = {
  supply: "fbo-supply", cargo: "fbo-cargoes", summary: "fbo-supply-summary",
  preview: "fbo-supply-preview", preflight: "fbo-draft/preflight",
  dropoff: "fbo-draft/dropoff-options", supplies: "supplies",
};
const req = body => ({
  url: "https://example.invalid/api/ozon/fbo-supply?run_id=fixture",
  headers: new Headers({ authorization: "Bearer fake-cron", "x-role": "senior_admin" }),
  json: async () => body,
});
const cache = new Map();
function source(file) {
  if (!cache.has(file)) cache.set(file, ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText);
  return cache.get(file);
}
function fixture({ row = active, authError = null, claims = { sub: actor }, dbError = null,
  failAuth = false, failLookup = false, respond } = {}) {
  const calls = [];
  let current = row;
  const session = { auth: { async getClaims() {
    calls.push("session"); if (failAuth) throw Error("synthetic transport");
    return { data: { claims }, error: authError };
  } } };
  const db = { from(table) {
    assert.equal(table, "app_user_access");
    const q = { select(columns) {
      assert.equal(columns, "admin_level,system_role,category_marketplace,is_blocked,must_change_password");
      return q;
    }, eq(column, value) { assert.equal(column, "user_id"); assert.equal(value, actor); return q; },
    async maybeSingle() { calls.push("access"); if (failLookup) throw Error("synthetic database");
      return { data: current, error: dbError }; } };
    return q;
  }};
  const business = name => () => { calls.push(name); throw Error("Unexpected business call: " + name); };
  const modules = {
    "@/lib/supabase/server": { createClient: async () => session },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/integrations/secrets": { getOzonCredentials: business("credentials") },
    "../../../../lib/integrations/secrets": { getOzonCredentials: business("credentials") },
    "@/lib/ozon-fbo-cargo-auto": {
      buildCargoPlan: business("cargoPlan"), createNextAutomaticCargoBatch: business("createCargo"),
    },
    "@/lib/supabase/server-credentials": {
      getSupabaseServerUrl: business("serverUrl"), getSupabaseServerSecretKey: business("serverKey"),
    },
  };
  const fakeProcess = { env: { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.invalid", SUPABASE_SECRET_KEY: "synthetic-only" } };
  const fetch = async (url, init) => {
    const parsed = new URL(url); const method = init?.method ?? "GET";
    calls.push(method + " " + parsed.pathname);
    if (!respond) throw Error("Unexpected fetch");
    return respond(parsed, method, init);
  };
  function load(file) {
    const m = { exports: {} };
    new Function("module", "exports", "require", "fetch", "process", source(file))(
      m, m.exports, name => { assert.ok(Object.hasOwn(modules, name), "unexpected module " + name); return modules[name]; },
      fetch, fakeProcess);
    return m.exports;
  }
  modules["@/lib/supabase/auth-rate-limit"] = load("lib/supabase/auth-rate-limit.ts");
  const access = load("lib/ozon/supply-access.ts");
  modules["@/lib/ozon/supply-access"] = access;
  return { calls, access, setRow: row => { current = row; },
    route: key => load("app/api/ozon/" + routes[key] + "/route.ts") };
}
const as = (system_role, category_marketplace = null) => ({ ...active, system_role, category_marketplace });
for (const [label, row, expected] of [
  ["manager", active, true],
  ["admin", { ...as(null), admin_level: "admin" }, true],
  ["senior admin", { ...as(null), admin_level: "senior_admin" }, true],
  ["Ozon category manager", as("category_manager", "ozon"), true],
  ["analyst", as("analyst"), false], ["procurement", as("procurement"), false], ["VED", as("ved"), false],
  ["WB category manager", as("category_manager", "wildberries"), null],
  ["YM category manager", as("category_manager", "yandex_market"), null],
  ["unassigned category manager", as("category_manager"), null],
  ["marketing", as("marketing"), null], ["unassigned", as(null), null],
  ["unknown admin level", { ...active, admin_level: "unexpected" }, null],
  ["missing", null, null], ["blocked admin", { ...active, admin_level: "admin", is_blocked: true }, null],
  ["unknown blocked", { ...active, is_blocked: null }, null],
  ["temporary password", { ...active, must_change_password: true }, null],
  ["unknown password", { ...active, must_change_password: null }, null],
]) {
  test("matrix: " + label, async () => {
    const f = fixture({ row }); const access = await f.access.getOzonSupplyAccess();
    assert.equal(access.ok, expected !== null);
    if (expected !== null) assert.equal(access.canManage, expected);
    else assert.equal(access.status, 403);
    assert.deepEqual(f.calls, ["session", "access"]);
  });
}
const methods = [["supply","GET"],["supply","POST"],["cargo","POST"],["summary","GET"],
  ["preview","GET"],["preview","POST"],["preflight","GET"],["dropoff","GET"],["supplies","GET"]];
for (const [label, options, status, expected] of [
  ["guest", { claims: null }, 401, ["session"]],
  ["unverified", { authError: { status: 401 } }, 401, ["session"]],
  ["rate limit", { authError: { status: 429 } }, 503, ["session"]],
  ["auth exception", { failAuth: true }, 503, ["session"]],
  ["database error", { dbError: {} }, 503, ["session", "access"]],
  ["database exception", { failLookup: true }, 503, ["session", "access"]],
  ["blocked", { row: { ...active, is_blocked: true } }, 403, ["session", "access"]],
  ["other marketplace", { row: as("category_manager", "wildberries") }, 403, ["session", "access"]],
  ["password change", { row: { ...active, must_change_password: true } }, 403, ["session", "access"]],
]) {
  test("every endpoint denies " + label + " before business calls", async () => {
    for (const [key, method] of methods) {
      const f = fixture(options);
      const response = await f.route(key)[method](req({ action: "create", request_id: "fixture" }));
      assert.equal(response.status, status, key + "/" + method);
      assert.deepEqual(f.calls, expected);
    }
  });
}
test("read-only role cannot create drafts, start, cancel, process or replace cargoes", async () => {
  for (const action of ["preview","start","cancel_order","process_next"]) {
    const f = fixture({ row: as("analyst") });
    assert.equal((await f.route("supply").POST(req({ action, run_id: "fixture", request_id: "fixture", cluster_ids: [1] }))).status, 403);
    assert.deepEqual(f.calls, ["session", "access"]);
  }
  const f = fixture({ row: as("procurement") });
  assert.equal((await f.route("cargo").POST(req({ action: "create", request_id: "fixture", replace_existing: true }))).status, 403);
  assert.deepEqual(f.calls, ["session", "access"]);
});
test("unknown and invalid actions are rejected before business calls", async () => {
  for (const key of ["supply", "cargo"]) for (const body of [null, [], 42, { action: "unexpected", request_id: "fixture" }]) {
    const f = fixture();
    assert.equal((await f.route(key).POST(req(body))).status, 400);
    assert.deepEqual(f.calls, ["session", "access"]);
  }
});
test("read-only GET calculates progress without PATCH or Ozon synchronization", async () => {
  const f = fixture({ row: as("analyst"), respond: (url, method) => {
    assert.equal(method, "GET");
    return Response.json(url.pathname.endsWith("_runs")
      ? [{ id: "fixture", status: "running", finished_at: null }]
      : [{ id: "request", status: "success", ozon_order_id: 123 }]);
  } });
  const result = await f.route("supply").GET(req());
  assert.equal(result.status, 200);
  assert.equal((await result.json()).progress.success, 1);
  assert.deepEqual(f.calls, ["session","access","GET /rest/v1/ozon_fbo_supply_runs",
    "GET /rest/v1/ozon_fbo_supply_runs","GET /rest/v1/ozon_fbo_supply_requests"]);
});
test("manager GET retains persisted progress update and rechecks access each request", async () => {
  const f = fixture({ respond: (url, method) => method === "PATCH" ? new Response(null, {status:204})
    : Response.json(url.pathname.endsWith("_runs") ? [{id:"fixture",status:"running",finished_at:null}] : []) });
  const route = f.route("supply");
  assert.equal((await route.GET(req())).status, 200);
  assert.ok(f.calls.includes("PATCH /rest/v1/ozon_fbo_supply_runs"));
  f.calls.length = 0; f.setRow({ ...active, is_blocked: true });
  assert.equal((await route.GET(req())).status, 403);
  assert.deepEqual(f.calls, ["session","access"]);
});
test("read-only preview metadata remains available", async () => {
  const f = fixture({ row: as("ved") });
  assert.equal((await f.route("preview").GET(req())).status, 200);
  assert.deepEqual(f.calls, ["session", "access"]);
});
