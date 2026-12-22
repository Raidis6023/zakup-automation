"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const credentialsSource = read("lib/supabase/server-credentials.ts");

// Run the real TypeScript implementation against simulated environment values,
// without exposing or accessing any production keys.
const js = ts.transpileModule(credentialsSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
function createCredentials(env, fileValue, fileFails = false) {
  const module = { exports: {} };
  const customRequire = name => {
    if (name === "server-only") return {};
    if (name === "node:fs") return {
      readFileSync(file, encoding) {
        assert.equal(file, "/run/secrets/supabase_secret_key");
        assert.equal(encoding, "utf8");
        if (fileFails) throw new Error("EACCES");
        return fileValue;
      },
    };
    throw new Error("Unexpected require: " + name);
  };
  const factory = vm.runInNewContext(
    "(function(require, module, exports, process) { " + js + " })",
    {}
  );
  factory(customRequire, module, module.exports, { env });
  return module.exports;
}
const rootEnv = {
  SUPABASE_INTERNAL_URL: "http://supabase-gateway:8000/",
  SUPABASE_URL: "https://obsolete.example.invalid",
  NEXT_PUBLIC_SUPABASE_URL: "https://panda.example.invalid",
};
assert.equal(
  createCredentials({ ...rootEnv, SUPABASE_SECRET_KEY: " direct " }).getSupabaseServerSecretKey(),
  "direct"
);
assert.equal(
  createCredentials({
    ...rootEnv, SUPABASE_SECRET_KEY_FILE: "/run/secrets/supabase_secret_key",
    SUPABASE_SERVICE_ROLE_KEY: "old-key",
  }, "file-secret\n").getSupabaseServerSecretKey(),
  "file-secret"
);
assert.equal(
  createCredentials({ ...rootEnv, SUPABASE_SERVICE_ROLE_KEY: "legacy" }).getSupabaseServerSecretKey(),
  "legacy"
);
assert.equal(
  createCredentials(rootEnv).getSupabaseServerUrl(),
  "http://supabase-gateway:8000"
);
assert.equal(
  createCredentials({ SUPABASE_URL: "http://legacy:8000" }).getSupabaseServerUrl(),
  "http://legacy:8000"
);
assert.throws(
  () => createCredentials({ ...rootEnv, SUPABASE_SECRET_KEY_FILE: "/run/secrets/supabase_secret_key" }, "", true).getSupabaseServerSecretKey(),
  /Не удалось прочитать/
);
assert.throws(
  () => createCredentials(rootEnv).getSupabaseServerSecretKey(),
  /Не настроен серверный ключ/
);

const sku = read("app/sku-list/page.tsx");
assert.match(sku, /readSkuCatalog\(\)/);
assert.match(sku, /<SkuListTabsClient marketScope=\{market\} catalog=\{market && catalog \? catalog.filter\(c=>c.marketplace===market\) : catalog\}/);
assert.match(read("app/sku-list/SkuListTabsClient.tsx"), /Не удалось загрузить список артикулов и остатки/);
const catalogSource = read("lib/sku-list/server.ts").split("export async function readSkuCatalog()")[1].split("\n}")[0];
assert.match(catalogSource, /const admin = createAdminClient\(\);\s+const cards: CatalogArticle\[\] = unwrap\(await admin\.rpc\("sku_list_live_catalog"\)\);/);
assert.match(catalogSource, /admin\.from\("products"\)[\s\S]*?\.eq\("supply_origin", "own_import"\)/);
assert.match(catalogSource, /admin\.from\("sku_product_flags"\)\.select\("master_code,flag"\)/);
assert.match(read("app/api/sku-list/status/route.ts"), /const db = createAdminClient\(\)/);
assert.match(read("lib/supabase/admin.ts"), /fetch: getServerSupabaseFetch\(\)/);
assert.match(read("app/zakup/page.tsx"), /createAdminClient\(\)\.rpc\("get_china_dashboard"\)/);
for (const file of ["app/ved/page.tsx", "app/actions.ts"]) {
  const content = read(file);
  assert.match(content, /getSupabaseServerSecretKey\(\)/, file);
  assert.match(content, /getSupabaseServerUrl\(\)/, file);
}
assert.match(read("lib/supabase/admin.ts"), /getSupabaseServerSecretKey\(\)/);
// Each route entry needs a literal config, including the /ved/orders re-export.
for (const file of [
  "app/ved/orders/page.tsx",
  "app/ved/page.tsx",
  "app/zakup/page.tsx",
  "app/sku-list/page.tsx",
]) {
  const content = read(file);
  assert.match(content, /^export const dynamic = "force-dynamic";$/m,
    file + ": must render at request time, without exposing secrets at build time");
}
assert.match(read("app/ved/orders/page.tsx"), /export \{ default \} from "\.\.\/page";/);
// Ozon rate-limit preflight and actual daily sync must use the same runtime
// credentials as the other migrated routes. Never bypass the preflight.
for (const file of ["app/api/ozon-sync-state/route.ts", "app/api/ozon/daily-sync/route.ts"]) {
  const content = read(file);
  assert.match(content, /getSupabaseServerUrl\(\)/, file);
  assert.match(content, /getSupabaseServerSecretKey\(\)/, file);
  assert.doesNotMatch(content, /process\.env\s*\.\s*NEXT_PUBLIC_SUPABASE_URL/, file);
  assert.doesNotMatch(content, /process\.env\s*\.\s*SUPABASE_SECRET_KEY\b/, file);
}
const ozonDaily = read("app/api/ozon/daily-sync/route.ts");
assert.match(ozonDaily, /await getOzonSyncStates\(\)[\s\S]*?!status\.ok\|\|data\.ok!==true[\s\S]*?status:503[\s\S]*?lastHttpStatus===429[\s\S]*?await executeDailySync\(request\)/,
  "The daily sync must check provider state and rate limits before contacting Ozon");
assert.match(read("app/ozon/actions.ts"), /await getOzonSyncStates\(\)/);
for (const file of [
  "app/api/yandex/daily-sync/route.ts",
  "app/api/yandex/sales/daily-preview/route.ts",
  "app/api/yandex/sales/daily-sync/route.ts",
]) {
  const content = read(file);
  assert.match(content, /getSupabaseServerUrl\(\)/, file);
  assert.match(content, /getSupabaseServerSecretKey\(\)/, file);
  assert.doesNotMatch(content, /process\.env\s*\.\s*NEXT_PUBLIC_SUPABASE_URL/, file);
}
const ymSync = read("app/api/yandex/sales/daily-sync/route.ts");
assert.match(ymSync, /getInternalAppOrigin\(\)/);
assert.match(ymSync, /preview\.preview_ok\s*!==\s*true/);
assert.match(ymSync, /replace_yandex_sales_daily/);
assert.match(read("app/api/yandex/daily-sync/route.ts"), /describeSalesPreviewFailure\(body\)/);
const sellerPlan=read("app/api/agents/ozon-finance-plan/route.ts");
const adPlan=read("lib/server/ozon-advertising-plan.ts");
assert.match(adPlan, /yesterday\.getTime\(\)-27\*86400000/);
assert.match(sellerPlan,/if\(schedulerV8\)return json\([\s\S]*?const newDays=await seedOzonAdvertising/);
assert.match(read("app/api/agents/ozon-finance-ads/route.ts"), /await seedOzonAdvertising\(today\)/);
assert.doesNotMatch(sellerPlan,/\.from\(['"]ozon_finance_ad_sync_jobs['"]\)/);
console.log("PASS: secure Supabase key file fallback, Docker gateway priority, visible SKU mapping failures");
