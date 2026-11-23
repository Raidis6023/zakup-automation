"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const pub = read("infra/public/Caddyfile");
const local = read("infra/local/Caddyfile");
const compose = read("compose.public.yaml");
const doc = read("docs/local-docker.md");

const apiPaths = config => {
  const m = config.match(/^\s*@supabase path (.+)$/m);
  assert.ok(m, "Supabase path matcher must be declared");
  return m[1].trim().split(/\s+/);
};
const publicPaths = apiPaths(pub);
assert.deepEqual(publicPaths, apiPaths(local),
  "Public and local routes must expose the same restricted Supabase prefixes");
assert.match(pub, /^\{\$PANDA_DOMAIN\} \{$/m);
assert.match(pub, /handle @supabase \{\s*reverse_proxy supabase-gateway:8000\s*\}/);
assert.match(pub, /handle \{\s*reverse_proxy panda-web:3000\s*\}/);
assert.doesNotMatch(pub, /reverse_proxy panda-proxy:8080|handle_path|trusted_proxies/);
assert.equal((pub.match(/\breverse_proxy\b/g) || []).length, 2);

const route = pathname => publicPaths.some(pattern => (
  pattern.endsWith("/*") ? pathname.startsWith(pattern.slice(0,-1)) : pathname === pattern
)) ? "supabase-gateway:8000" : "panda-web:3000";
for (const url of [
  "/auth/v1", "/auth/v1/token", "/rest/v1", "/rest/v1/products",
  "/storage/v1/object/sign/avatars/foo", "/realtime/v1/websocket",
  "/functions/v1/hello",
]) assert.equal(route(url), "supabase-gateway:8000", "Missing API route: " + url);
for (const url of [
  "/", "/login", "/api/admin/integrations", "/not-an-api", "/studio", "/auth",
]) assert.equal(route(url), "panda-web:3000", "Leaking gateway path: " + url);

assert.match(compose, /profiles:\s*\["public"\]/);
assert.match(compose, /PANDA_DOMAIN: \$\{PANDA_DOMAIN:\?/);
assert.deepEqual(
  [...compose.matchAll(/"0\.0\.0\.0:(\d+):(\d+)"/g)].map(m=>m[1] + ":" + m[2]),
  ["80:80", "443:443"],
  "Only HTTP certificate challenge and HTTPS may be publicly exposed");
assert.match(compose, /panda_https_data:\/data/);
assert.match(compose, /panda_https_config:\/config/);
assert.match(compose, /panda_shared:[\s\S]*?external: true/);
assert.match(compose, /no-new-privileges:true/);
assert.doesNotMatch(compose, /network_mode:\s*host|5432:5432|8000:8000|3000:3000/);
assert.match(doc, /исключает двойное проксирование/);
console.log("PASS: public TLS routes directly to Panda and allowlisted Supabase APIs; no extra exposed ports");
