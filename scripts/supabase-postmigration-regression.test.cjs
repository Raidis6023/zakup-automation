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
assert.match(sku, /getSupabaseServerUrl\(\)/);
assert.match(sku, /getSupabaseServerSecretKey\(\)/);
assert.match(sku, /if \(!response\.ok\)\s*\{\s*throw new Error/);
assert.doesNotMatch(sku, /return \[\] as T/);
assert.match(sku, /Ошибка загрузки ЕНОТ и SKU/);
for (const file of ["app/zakup/page.tsx", "app/ved/page.tsx", "app/actions.ts", "app/api/sku-list/status/route.ts"]) {
  const content = read(file);
  assert.match(content, /getSupabaseServerSecretKey\(\)/, file);
  assert.match(content, /getSupabaseServerUrl\(\)/, file);
}
assert.match(read("lib/supabase/admin.ts"), /getSupabaseServerSecretKey\(\)/);
console.log("PASS: secure Supabase key file fallback, Docker gateway priority, visible SKU mapping failures");
