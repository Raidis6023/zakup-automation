const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(relative, imports = {}) {
  const filename = path.resolve(__dirname, '..', relative);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function('require', 'exports', 'module', source)(
    name => Object.hasOwn(imports, name) ? imports[name] : require(name), loaded.exports, loaded,
  );
  return loaded.exports;
}

const metrics = load('lib/ozon/campaign-metrics.ts');
const warnings = load('lib/yandex/promotion-warning.ts');
const day = '2026-11-23';
const counts = { views: 1, clicks: null, carts: null, orders: null, revenue: null };
const warning = { code: 'MISSING_EXPENSE', missing_rows: 1, missing_offers: 1, offers: [{ row: 22, offer_id: 'A' }] };
const complete = ['sales', 'shows'].map(kind => ({ day, kind, status: 'complete', error: null }));
const observations = [
  { day, kind: 'shows', offer_id: 'A', expense: null, ...counts },
  { day, kind: 'shows', offer_id: 'B', expense: 0, ...counts },
];
async function readOffer(offer, jobs = complete, daily = observations, from = day) {
  const db = { from(table) {
    let rows = table === 'yandex_promotion_daily' ? daily : jobs;
    let fields;
    return {
      select(keys) { fields = keys; return this; },
      eq(key, value) { rows = rows.filter(row => row[key] === value); return this; },
      gte(key, value) { rows = rows.filter(row => row[key] >= value); return this; },
      lte(key, value) {
        rows = rows.filter(row => row[key] <= value);
        const data = fields === '*' ? rows : rows.map(row => Object.fromEntries(fields.split(',').map(k => [k, row[k]])));
        return Promise.resolve({ data, error: null });
      },
    };
  } };
  const route = load('app/api/agents/yandex-finance-campaigns/route.ts', {
    '../../../../lib/yandex/finance-access': { financeAccess: async () => db },
    '../../../../lib/yandex/finance': { validDate: () => true },
    '../../../../lib/yandex/promotion-warning': warnings,
    '../../../../lib/ozon/campaign-metrics': metrics, './worker': {},
  });
  const request = new Request('http://localhost/?offer_id=' + offer + '&from=' + from + '&to=' + day);
  const response = await route.GET(request);
  assert.equal(response.status, 200);
  return response.json();
}

test('a completed report on the migrated schema reads the stored null expense and impression', async () => {
  const jobs = [complete[0], { ...complete[1], warning }];
  const report = await readOffer('A', jobs);
  let point = report.campaigns.find(c => c.id === 'shows').days[0];
  assert.equal(report.complete, true);
  assert.equal(report.loading, false);
  assert.deepEqual(report.missingExpenseDays, [day]);
  assert.equal(point.available, true);
  assert.equal(point.views, 1);
  assert.equal(point.expense, null);
  assert.equal(point.cpm, null);
  for (const id of ['B', 'absent-in-complete-report']) {
    const other = await readOffer(id, jobs);
    point = other.campaigns.find(c => c.id === 'shows').days[0];
    assert.deepEqual(other.missingExpenseDays, []);
    assert.equal(point.expense, 0);
    assert.equal(point.views, id === 'B' ? 1 : 0);
  }
});

test('a completed job on the original schema returns the current report metrics when daily data is missing or stale', async () => {
  const error = warnings.encodePromotionWarning(warning, [{ offer_id: 'A', expense: null, ...counts }]);
  const jobs = [complete[0], { ...complete[1], error }];
  const known = observations[1];
  for (const daily of [[known], [known, { ...observations[0], expense: 99, views: 430 }]]) {
    const report = await readOffer('A', jobs, daily);
    const point = report.campaigns.find(c => c.id === 'shows').days[0];
    assert.equal(report.warning, null);
    assert.equal(report.complete, true);
    assert.deepEqual(report.missingExpenseDays, [day]);
    assert.equal(point.views, 1);
    assert.equal(point.expense, null);
    assert.equal(point.cpm, null);
    const other = await readOffer('B', jobs, daily);
    assert.deepEqual(other.missingExpenseDays, []);
    assert.equal(other.campaigns.find(c => c.id === 'shows').days[0].expense, 0);
  }
  const previous = '2026-11-22';
  const failure = { day: previous, kind: 'sales', status: 'failed', error: 'Не удалось получить отчёт' };
  const report = await readOffer('A', [...jobs, failure], [known], previous);
  assert.equal(report.warning, failure.error);
  assert.equal(report.complete, false);
});

test('a missing cost preserves known counts and CTR, and stays unknown in daily and period money totals', () => {
  const known = { expense: 10, views: 100, clicks: 2, carts: 0, orders: 1, revenue: 50, available: true };
  const missing = { ...known, expense: null };
  const combined = metrics.sumCampaignMetrics([known, missing]);
  for (const result of [metrics.campaignMetrics(combined), metrics.observedCampaignMetrics([known, missing])]) {
    for (const key of ['expense', 'cpm', 'cpc', 'cpo', 'drr']) assert.equal(result[key], null, key);
    assert.equal(result.views, 200);
    assert.equal(result.orders, 2);
    assert.equal(result.ctr, 0.02);
  }
  assert.equal(metrics.campaignMetrics({ ...known, expense: 0 }).cpm, 0);
});
