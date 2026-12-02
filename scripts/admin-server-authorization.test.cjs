"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const actor = "abcdef01-1234-4123-8123-123456789abc";
const target = "abcdef02-1234-4123-8123-123456789abc";
const active = { admin_level: "senior_admin", is_blocked: false };
function fixture(accessResults) {
  const calls = [];
  let reads = 0;
  const session = { auth: { getUser: async () => ({ data: { user: { id: actor, email: "actor@example.invalid" } }, error: null }) } };
  const admin = {
    from(table) {
      const q = {
        select(columns) { if (table === "app_user_access") assert.equal(columns, "admin_level,is_blocked"); return q; },
        eq() { return q; },
        ilike() { return q; },
        async maybeSingle() {
          if (table === "app_user_access") {
            calls.push("access");
            assert.ok(reads < accessResults.length, "unexpected access lookup");
            return accessResults[reads++];
          }
          if (table === "app_profiles") return { data: null, error: null };
          if (table === "app_access_requests") return { data: { id: target, email: "target@example.invalid", first_name: "Test", last_name: "User" }, error: null };
          throw Error("unexpected lookup " + table);
        },
        update() { calls.push("approve"); return q; },
        delete() { calls.push("cleanup:" + table); return q; }
      };
      return q;
    },
    auth: { admin: {
      async getUserById() { calls.push("target"); return { data: { user: { id: target, email: "target@example.invalid" } }, error: null }; },
      async deleteUser() { calls.push("delete"); return { error: null }; }
    }},
    storage: { from() { return { list: async () => ({ data: [], error: null }) }; } },
    async rpc(name) { calls.push(name); return { error: null }; }
  };
  const modules = {
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/supabase/server": { createClient: async () => session },
    "@/lib/supabase/admin": { createAdminClient: () => admin },
    "@supabase/supabase-js": { createClient: () => ({ auth: {
      async signInWithPassword() { calls.push("verify"); return { data: { user: { id: actor } }, error: null }; },
      async signOut() { return { error: null }; }
    }}) }
  };
  function load(file) {
    const m = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText;
    new Function("module", "exports", "require", source)(m, m.exports, name => {
      assert.ok(Object.hasOwn(modules, name), "unexpected module " + name);
      return modules[name];
    });
    return m.exports;
  }
  return { calls, deleteRoute: load("app/api/admin/users/delete/route.ts"), actions: load("app/access-request-actions.ts") };
}
const row = data => ({ data, error: null });
const req = targetUserId => ({ json: async () => ({ targetUserId }) });
const approval = { requestId: target, systemRole: "analyst", categoryMarketplace: null, adminPassword: "synthetic-only" };
for (const [label, access] of [
  ["blocked", row({ ...active, is_blocked: true })],
  ["unknown blocking state", row({ ...active, is_blocked: null })],
  ["missing", row(null)],
  ["employee", row({ admin_level: "none", is_blocked: false })]
]) {
  test(label + " actor cannot delete, approve or reject", async () => {
    const f = fixture([access, access, access]);
    assert.equal((await f.deleteRoute.POST(req(target))).status, 403);
    assert.equal((await f.actions.approveAccessRequest(approval)).ok, false);
    assert.equal((await f.actions.rejectAccessRequest(target)).ok, false);
    assert.deepEqual(f.calls, ["access", "access", "access"]);
  });
}
test("case-insensitive self deletion and null body rejected", async () => {
  const f = fixture([]);
  assert.equal((await f.deleteRoute.POST(req(actor.toUpperCase()))).status, 400);
  assert.equal((await f.deleteRoute.POST({ json: async () => null })).status, 400);
  assert.deepEqual(f.calls, []);
});
test("ordinary administrator cannot delete", async () => {
  const f = fixture([row({ admin_level: "admin", is_blocked: false })]);
  assert.equal((await f.deleteRoute.POST(req(target))).status, 403);
  assert.deepEqual(f.calls, ["access"]);
});
test("delete rechecks authorization after lookups", async () => {
  const f = fixture([row(active), row({ ...active, is_blocked: true })]);
  assert.equal((await f.deleteRoute.POST(req(target))).status, 403);
  assert.deepEqual(f.calls, ["access", "target", "access"]);
});
test("approval rechecks after credential verification", async () => {
  const f = fixture([row(active), row({ ...active, admin_level: "none" })]);
  assert.equal((await f.actions.approveAccessRequest(approval)).ok, false);
  assert.deepEqual(f.calls, ["access", "verify", "access"]);
});
test("authorized delete, approval and rejection remain available", async () => {
  const f = fixture([row(active), row(active), row(active), row(active), row(active)]);
  assert.equal((await f.deleteRoute.POST(req(target))).body.ok, true);
  assert.equal((await f.actions.approveAccessRequest(approval)).ok, true);
  assert.equal((await f.actions.rejectAccessRequest(target)).ok, true);
  assert.deepEqual(f.calls, ["access", "target", "access", "delete", "cleanup:app_profiles", "cleanup:app_user_access", "cleanup:app_access_requests", "access", "verify", "access", "approve", "access", "app_reject_access_request"]);
});
