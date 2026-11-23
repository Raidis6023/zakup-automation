"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

// Every active Ozon feature must read Seller credentials from the same
// admin-managed encrypted store. Do not reintroduce build-time credentials.
const files = [
  "app/api/ozon/daily-sync/route.ts",
  "app/api/ozon-sync-sales/route.ts",
  "app/api/ozon-sync-stocks/route.ts",
  "app/api/ozon/supplies/route.ts",
  "app/api/ozon/fbo-cargoes/route.ts",
  "app/api/ozon/fbo-supply/route.ts",
  "app/api/ozon/fbo-draft/dropoff-options/route.ts",
  "app/api/ozon/fbo-draft/preflight/route.ts",
  "app/api/ozon/fbo-supply-preview/route.ts",
  "app/api/ved-orders/[id]/sync-photos/route.ts",
  "lib/ved-order-photo-sync.ts",
  "lib/ozon-fbo-cargo-auto.ts",
];

for (const file of files) {
  const code = read(file);
  assert.match(code, /getOzonCredentials\s*\(/, file + ": no shared credential reader");
  assert.doesNotMatch(
    code,
    /process\.env\s*\.\s*OZON_(?:CLIENT_ID|API_KEY)\b/,
    file + ": hard-coded Ozon environment credentials remain",
  );
}

const example = read(".env.docker.example");
assert.doesNotMatch(example, /^SUPABASE_SECRET_KEY=/m);
assert.doesNotMatch(example, /^CRON_SECRET=/m);
assert.match(read("lib/integrations/secrets.ts"), /workspace_get_integration_secrets/);
assert.match(read("app/api/admin/integrations/route.ts"), /workspace_upsert_integration_secrets/);

// Procurement and WB finance helpers must use the same admin-managed Vault
// as the rest of Panda. Test-only WB_TEST_TOKEN remains a fallback.
const chinaOrderFeed = read("lib/china/wb-order-feed.ts");
const wbFinanceAux = read("app/api/agents/wb-finance-aux-sync/route.ts");
for (const [file, code] of [
  ["lib/china/wb-order-feed.ts", chinaOrderFeed],
  ["app/api/agents/wb-finance-aux-sync/route.ts", wbFinanceAux],
]) {
  assert.match(code, /getIntegrationSecret\s*\(\s*["']wb_read_token["']\s*\)/,
    file + ": WB token does not come from the admin-managed Vault");
  assert.doesNotMatch(code, /process\s*\.\s*env\s*(?:\.\s*WB_READ_TOKEN\b|\[\s*["']WB_READ_TOKEN["']\s*\])/,
    file + ": direct WB_READ_TOKEN environment access bypasses admin keys");
}
assert.match(chinaOrderFeed, /await\s+getIntegrationSecret\(/);
assert.match(wbFinanceAux, /async function syncStorage[\s\S]*?await getIntegrationSecret\(\s*["']wb_read_token["']\s*\)/);

console.log("PASS: Ozon and WB credentials use admin-managed Vault; no direct WB_READ_TOKEN in critical helpers");
