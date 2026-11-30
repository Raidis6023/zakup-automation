import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const cron = read("app/api/internal/marketplace-cover-cron/route.ts");
const route = read("app/api/marketplace-cover-tests/route.ts");
const ui = read("app/marketplace-cover/CoverTest.tsx");
assert.match(cron, /disabled: true/);
assert.match(cron, /status: 401/);
for (const source of [cron, route, ui]) {
  assert.doesNotMatch(source, /fetch\(|createAdminClient|publishGallery|\.upload\(|getPublicUrl|process\.env\.PANDA_COVER_TESTS_ENABLED/);
}
assert.match(route, /export async function GET\(\) \{ return disabled\(\); \}/);
assert.match(route, /export async function POST\(\) \{ return disabled\(\); \}/);
assert.match(route, /status: 503/);
assert.doesNotMatch(read("infra/scheduler/runner.mjs"), /marketplace-cover-cron|pollCoverTests/);
assert.doesNotMatch(read("lib/supabase/proxy.ts"), /marketplace-cover-cron/);
assert.doesNotMatch(read("app/ui/MarketplaceTabs.tsx"), /\["ab-test",/);
assert.ok(!existsSync(new URL("../supabase/migrations/20261127000100_marketplace_cover_tests.sql", import.meta.url)));
console.log("PASS: A/B cover tests disabled, no mutation or pending infrastructure");
