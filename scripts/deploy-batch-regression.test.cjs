"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const batch = fs.readFileSync(path.join(__dirname, "..", "deploy.bat"), "utf8");

const required = [
  ["gh auth status", "GitHub CLI authentication is checked"],
  ['if not "%PANDA_SSH_TARGET:~0,9%"=="deployer@" goto invalid_ssh_target', "SSH target is restricted to deployer"],
  ["branches/%BRANCH%/protection", "main branch protection is checked"],
  [".required_pull_request_reviews != null", "main requires pull requests"],
  [".enforce_admins.enabled", "branch protection applies to administrators"],
  [".strict", "required checks require an up-to-date branch"],
  ["select(.app_id == 15368)", "required checks are bound to GitHub Actions"],
  [".allow_force_pushes.enabled", "force pushes are disabled"],
  [".allow_deletions.enabled", "main cannot be deleted"],
  ["docker-release", "Docker CI is required"],
  ["typecheck", "TypeScript CI is required"],
  ["windows-launcher", "Windows batch parser CI is required"],
  ["panda-deployment.yml", "deployment workflow is checked"],
  ["main-typecheck.yml", "TypeScript workflow is checked"],
  ['--commit "%TARGET_SHA%"', "CI is checked against the exact main SHA"],
  ["--event push", "only main push runs are accepted"],
  ['if /i not "%FORCE_PUSH_ALLOWED%"=="false"', "unknown force-push setting is denied"],
  ['if /i not "%DELETION_ALLOWED%"=="false"', "unknown deletion setting is denied"],
  ["StrictHostKeyChecking=yes", "SSH host keys are verified"],
  ["BatchMode=yes", "SSH never falls back to interactive password entry"],
  ["PasswordAuthentication=no", "SSH password authentication is disabled"],
  ["PreferredAuthentications=publickey", "SSH uses public-key authentication"],
  ['"sudo -n /usr/local/sbin/panda-update" < "%SHA_FILE%"', "fixed sudo wrapper receives only checked SHA via stdin"],
  ["--json headSha,status,conclusion", "run status is read in one response"],
  ['if not "%RUN_SHA%"=="%TARGET_SHA%" exit /b 1', "workflow run must match exact SHA"],
  ['if "%DEPLOY_RC%"=="2" goto scheduler_review', "Scheduler quarantine is handled separately"],
  ["Do not retry blindly", "uncertain deployment states are not retried automatically"],
  ['if not "%~1"=="" goto invalid_arguments', "the launcher rejects arbitrary arguments"],
];

for (const [needle, description] of required) {
  assert.ok(batch.includes(needle), "Missing safety invariant: " + description);
}

for (const forbidden of ["sshpass", "sudo -S", "sudo -E", "docker compose", "docker exec"]) {
  assert.ok(!batch.toLowerCase().includes(forbidden.toLowerCase()), "Unexpected privileged/deployment bypass: " + forbidden);
}

console.log("PASS: Windows deployment launcher safety invariants");
