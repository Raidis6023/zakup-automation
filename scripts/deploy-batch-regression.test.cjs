"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const batch = fs.readFileSync(path.join(__dirname, "..", "deploy.bat"), "utf8");

for (const needle of [
  'if not "%~1"=="" exit /b 64',
  "pause",
  "# PANDA_POWERSHELL",
  "System32\\OpenSSH",
  "https://api.github.com/repos/Raidis6023/zakup-automation",
  "branch=main&event=push&head_sha=$Sha",
  "panda-deployment.yml",
  "main-typecheck.yml",
  "docker-release",
  "windows-launcher",
  "typecheck",
  "StrictHostKeyChecking yes",
  "GlobalKnownHostsFile none",
  "PasswordAuthentication no",
  "IdentityAgent none",
  "mpvm.gctitan.net ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG4cnauoMA1Is8TYqsfx4gU4Y74JBJMVozsWXfSFzSKO",
  "SHA256:yUwg4/pbPXTo85dHvhB1vWvUBAvZKXoaOMKZwEb/cqw",
  "Initialize-HostTrust $known",
  "HostKeyAlgorithms ssh-ed25519",
  "UpdateHostKeys no",
  'restrict,command="/usr/bin/sudo -n /usr/local/sbin/panda-update"',
  "'invalid' | & $ssh @sshArgs",
  "$sha | & $ssh @sshArgs",
  "Do not retry blindly",
]) {
  assert.ok(batch.includes(needle), "Missing launcher invariant: " + needle);
}

for (const forbidden of ["ssh-keyscan", "Read-Host", "gh auth", "/branches/main/protection", "StrictHostKeyChecking no", "accept-new", "sshpass", "sudo -S", "sudo -E", "docker compose", "docker exec", "ExecutionPolicy Bypass"]) {
  assert.ok(!batch.toLowerCase().includes(forbidden.toLowerCase()), "Unexpected requirement or bypass: " + forbidden);
}

console.log("PASS: standalone deployment launcher invariants");
