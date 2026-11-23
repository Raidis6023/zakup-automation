"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const compose = read("compose.lan.yaml");
const lan = read("infra/lan/Caddyfile");
const local = read("infra/local/Caddyfile");
const paths = config => {
  const match = config.match(/^\s*@supabase path ([^\n]+)$/m);
  assert.ok(match, "Missing API allowlist");
  return match[1].trim().split(/\s+/);
};
assert.deepEqual(paths(lan), paths(local));
assert.match(compose, /profiles:\s*\["lan"\]/);
assert.match(compose, /host_ip:\s*\$\{PANDA_LAN_IP:\?/);
assert.match(compose, /published:\s*"443"/);
assert.match(compose, /target:\s*8443/);
assert.match(compose, /protocol:\s*tcp/);
assert.match(compose, /external: true/);
assert.match(compose, /panda_lan_certs:\/data/);
assert.match(compose, /panda_lan_config:\/config/);
assert.doesNotMatch(compose, /0\.0\.0\.0|published:\s*"(80|8080|3000|5432|8000)"/);
assert.doesNotMatch(compose, /network_mode:\s*host|docker\.sock|scheduler/);
assert.match(lan, /https:\/\/\{\$PANDA_LAN_IP\}:8443, https:\/\/mpvm\.gctitan\.net:8443 \{/,
  "Both old IP and the internal FQDN must stay available through the same Caddy route");
assert.equal((lan.match(/^https:\/\//gm)||[]).length, 1,
  "The IP and FQDN must share a single TLS route and backend");
assert.match(read("infra/lan/check.sh"), /getent ahostsv4 "\$hostname"/,
  "Readiness must verify internal DNS before switching client origin");
assert.match(read("infra/lan/check.sh"), /NEXT_PUBLIC_SUPABASE_URL "https:\/\/\$hostname"/,
  "Browser URL must point to the internal FQDN");
assert.match(read("infra/lan/check.sh"), /API_EXTERNAL_URL "https:\/\/\$hostname\/auth\/v1"/,
  "Auth callback URL must use the internal FQDN");
assert.match(lan, /^\s*tls internal\s*$/m);
assert.match(lan, /^\s*default_sni \{\$PANDA_LAN_IP\}\s*$/m,
  "Clients connecting directly to the office IP omit TLS SNI; Caddy must select the IP certificate");
assert.match(lan, /^\s*skip_install_trust\s*$/m,
  "The LAN CA trust is configured on employees' computers, not inside the read-only proxy");
assert.equal((lan.match(/^\s*default_sni\s+/gm) || []).length, 1);

assert.match(lan, /reverse_proxy supabase-gateway:8000/);
assert.match(lan, /reverse_proxy panda-web:3000/);
assert.doesNotMatch(lan, /panda-proxy:8080|tls_insecure_skip_verify|handle_path/);
assert.equal((lan.match(/\breverse_proxy\b/g)||[]).length,2);

// Negative preflight cases must fail before any Docker/network changes.
const { spawnSync } = require("node:child_process");
for (const bad of ["0.0.0.0", "8.8.8.8", "172.32.1.10", "192.168.001.2",
                   "192.168.1.999", "invalid", ""]) {
  const result = spawnSync("bash", ["infra/lan/check.sh", "--network"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PANDA_LAN_IP: bad },
    encoding: "utf8",
  });
  assert.equal(result.status, 78, "Untrusted LAN address accepted: " + JSON.stringify(bad));
  assert.match(result.stderr, /LAN CHECK BLOCKED/);
}
console.log("PASS: office LAN HTTPS routes, local CA persistence and rejected non-private IPs");

