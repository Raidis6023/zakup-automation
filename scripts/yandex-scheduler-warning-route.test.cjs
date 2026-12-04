const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const { NextRequest } = require('next/server');

const day = '2026-11-23';
const url = 'http://localhost/api/agents/yandex-finance-campaigns-cron?from=' + day + '&to=' + day;
const auth = { authorization: 'Bearer fixture-secret' };
const scheduled = { ...auth, 'X-Panda-Scheduler-Attempt': '2026-12-04T03:58' };

function load(filename, dependencies = {}) {
  const src = readFileSync(filename, 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'process', js)(
    name => dependencies[name] ?? require(name), mod, mod.exports, { env: { CRON_SECRET: 'fixture-secret' } },
  );
  return mod.exports;
}

const warnings = load('lib/yandex/promotion-warning.ts');
const summary = { code: 'MISSING_EXPENSE', missing_rows: 1, missing_offers: 1, offers: [{ offer_id: 'Товар 22', row: 22 }] };
const warned = { day, kind: 'shows', status: 'complete', error: warnings.encodePromotionWarning(summary, [
  { offer_id: 'Товар 22', expense: null, views: 1, clicks: null, carts: null, orders: null, revenue: null },
]) };

function fixture(jobs, results = []) {
  const calls = [];
  const db = { from(table) {
    assert.equal(table, 'yandex_promotion_jobs');
    return {
      upsert: async () => ({ error: null }),
      select(fields) {
        assert.equal(fields, '*');
        return { in: () => ({ order: async () => ({ data: jobs, error: null }) }) };
      },
    };
  } };
  const deps = {
    '@/lib/server/november-finance-recovery': {},
    '../../../../lib/supabase/admin': { createAdminClient: () => db },
    '../yandex-finance-campaigns/worker': { advancePromotion: async (_scope, scheduled) => {
      calls.push(scheduled);
      return results.shift() ?? { ok: true, phase: 'idle' };
    } },
    '../../../../lib/yandex/finance-access': { financeAccess: async () => {} },
    '../../../../lib/yandex/promotion-warning': warnings,
  };
  return { handlers: load('app/api/agents/yandex-finance-campaigns-cron/route.ts', deps), calls };
}

test('a stored warning survives the next worker step and counts towards completed coverage', async () => {
  const f = fixture([{ day, kind: 'sales', status: 'complete' }, warned], [{ ok: true, phase: 'saved' }]);
  const result = await (await f.handlers.GET(new NextRequest(url, { headers: scheduled }))).json();
  assert.deepEqual(f.calls, [true, true]);
  assert.equal(result.finished, 1);
  assert.equal(result.phase, 'idle');
  assert.equal(result.coverage_complete, true);
  assert.equal(result.complete_reports, 2);
  assert.equal(result.failed_reports, 0);
  assert.equal(result.warning_reports, 1);
  assert.deepEqual(result.report_warning, { report_day: day, offer_id: 'Товар 22', row: 22 });
});

test('stored warnings from both schema versions count, including when old and new reports coexist', async () => {
  const previous = '2026-11-22';
  const jobs = [
    { day: previous, kind: 'sales', status: 'complete' },
    { day: previous, kind: 'shows', status: 'complete', warning: summary },
    { day, kind: 'sales', status: 'complete' },
    warned,
  ];
  const request = new NextRequest(url.replace('from=' + day, 'from=' + previous), { headers: scheduled });
  const result = await (await fixture(jobs).handlers.GET(request)).json();
  assert.deepEqual(result.report_warning, { report_day: previous, offer_id: 'Товар 22', row: 22 });
  assert.equal(result.warning_reports, 2);
  assert.equal(result.coverage_complete, true);
  assert.equal(result.failed_reports, 0);
  assert.equal(result.report_error, undefined);
});

test('a warning cannot hide an unfinished or failed report in the same window', async () => {
  for (const status of ['pending', 'failed']) {
    const f = fixture([warned, { day, kind: 'sales', status, updated_at: day + 'T12:00:00Z' }]);
    const result = await (await f.handlers.GET(new NextRequest(url, { headers: scheduled }))).json();
    assert.equal(result.coverage_complete, false);
    assert.equal(result.complete_reports, 1);
    assert.equal(result.warning_reports, 1);
    assert.equal(result.failed_reports, status === 'failed' ? 1 : 0);
    if (status === 'failed') assert.equal(result.diagnostic_code, 'REPORT_QUEUE_FAILED');
  }
});

test('only an authenticated runner attempt opts in, including when manual POST forwards to GET', async () => {
  const f = fixture([]);
  assert.equal((await f.handlers.GET(new NextRequest(url, { headers: { 'X-Panda-Scheduler-Attempt': '1' } }))).status, 401);
  assert.deepEqual(f.calls, []);
  await f.handlers.GET(new NextRequest(url, { headers: auth }));
  await f.handlers.POST(new NextRequest(url, { method: 'POST', headers: scheduled, body: JSON.stringify({ from: day, to: day }) }));
  assert.deepEqual(f.calls, [false, false]);
});
