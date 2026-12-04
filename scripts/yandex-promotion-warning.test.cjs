const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const XLSX = require('xlsx');

function loadTs(filename, imports, fetch) {
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', 'fetch', source)(name => imports[name] ?? require(name), exports, fetch);
  return exports;
}
const metrics = loadTs('lib/ozon/campaign-metrics.ts', {});
const parser = loadTs('lib/yandex/campaign-metrics.ts', { '../ozon/campaign-metrics': metrics });
const day = '2026-11-23', offer = 'Тестовые капсулы';
const shows = ['Ваш SKU', 'Показы товаров с бустом', 'Клики по товарам с бустом', 'Расчётные расходы на буст, ₽'];
const sales = ['Ваш SKU', 'Показы товара с бустом', 'Клики по товару с бустом', 'Расходы на буст, ₽'];

function workbook(rows, header = shows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows]), 'Отчёт по товарам');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

function fixture(bytes, { kind = 'shows', failJobWrite = false } = {}) {
  const job = { day, kind, status: 'requested', report_id: 'local-report' };
  const daily = new Map(), events = [];
  const db = { from(table) {
    let update;
    const filters = new Map();
    function result() {
      if (table === 'yandex_promotion_jobs') {
        if (![...filters].every(([k,v]) => job[k] === v)) return { data: null };
        if (failJobWrite && update?.status === 'complete') return { error: new Error('Write failed') };
        Object.assign(job, update);
        return { data: { ...job } };
      }
      if (table === 'yandex_promotion_control') return { data: {} };
      return { data: null };
    }
    return {
      select() { return this }, eq(k,v) { filters.set(k,v); return this }, update(v) { update = v; return this },
      limit() { return this }, order() { return this }, or() { return this }, lte() { return this },
      abortSignal() { return this }, async maybeSingle() { return result() }, async single() { return result() },
      then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject) },
      async insert(row) { events.push(row); return {} },
      async upsert(rows) { for (const row of rows) daily.set(row.offer_id,row); return {} },
    };
  } };
  const fetch = async url => {
    if (url.toString().endsWith('/v2/reports/info/local-report'))
      return Response.json({ result: { status: 'DONE', file: 'https://yandex.net/local-file' } });
    assert.equal(url.toString(), 'https://yandex.net/local-file');
    return new Response(bytes);
  };
  const worker = loadTs('app/api/agents/yandex-finance-campaigns/worker.ts', {
    '@/lib/integrations/secrets': { getIntegrationSecret: async () => 'fixture' },
    '@/infra/scheduler/diagnostics.mjs': { safeStackFrames: () => [] },
    '../../../../lib/supabase/admin': { createAdminClient: () => db },
    '../../../../lib/yandex/campaign-metrics': parser,
  }, fetch);
  return { run: scheduled => worker.advancePromotion(undefined, scheduled), job, daily, events };
}

test('scheduled shows keep missing expense null, preserve counts, record exact warning and finish once', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ['SKU-' + i, 3, 0, i]);
  rows.push([offer, 1, null, null], [offer, 3, 1, 1.5]);
  const work = fixture(workbook(rows));
  const res = await work.run(true);
  assert.equal(res.ok, true);
  assert.equal(res.phase, 'saved');
  assert.deepEqual(work.job.warning, { code: 'MISSING_EXPENSE', missing_rows: 1, missing_offers: 1, offers: [{ offer_id: offer, row: 22 }] });
  assert.equal(work.job.status, 'complete');
  assert.equal(work.job.error, null);
  assert.equal(work.daily.size, 21);
  assert.equal(work.daily.get(offer).expense, null);
  assert.equal(work.daily.get(offer).views, 4);
  assert.equal(work.daily.get(offer).clicks, null);
  assert.equal(work.daily.get('SKU-0').expense, 0);
  assert.equal(work.events[0].details.valid_offers, 20);
  assert.deepEqual(work.events[0].details.warning, work.job.warning);
  assert.equal((await work.run(true)).phase, 'idle');
});

test('manual shows and scheduled sales preserve their strict missing expense handling', async () => {
  for (const [kind, header, scheduled] of [['shows', shows, false], ['sales', sales, true]]) {
    const work = fixture(workbook([[offer, 1, null, null], ['OK', 5, 1, 2]], header), { kind });
    assert.equal((await work.run(scheduled)).diagnostic_code, 'REPORT_PARSE_FAILED');
    assert.equal(work.job.status, 'failed');
    assert.equal(work.daily.has(offer), false);
    assert.equal(work.daily.get('OK').expense, 2);
  }
});

test('invalid counts and amounts stay errors, and a failed job write remains retryable', async () => {
  for (const [value, expected] of [[[offer, 1.5, null, null], 'NONINTEGER_COUNT'], [[offer, 1, 0, 'oops'], 'INVALID_NUMBER']]) {
    const work = fixture(workbook([value]));
    assert.equal((await work.run(true)).diagnostic_code, 'REPORT_PARSE_FAILED');
    assert.match(work.job.error, new RegExp(expected));
  }
  const work = fixture(workbook([[offer, 1, null, null]]), { failJobWrite: true });
  assert.equal((await work.run(true)).diagnostic_code, 'DATABASE');
  assert.equal(work.job.status, 'failed');
  assert.equal(work.job.warning, undefined);
  assert.equal(work.job.report_id, 'local-report');
});

test('JSON offer rows preserve nullable expense and explicit zero by the same rules', () => {
  const issues = { missing: [], offers: new Set(), keepMissingExpense: true };
  const rows = parser.parseShowsJson([
    { offerId: offer, shows: 1, clicks: null },
    { offerId: 'zero', shows: 2, clicks: 0, cost: 0 },
  ], issues);
  assert.equal(rows[0].views,1);
  assert.equal(rows[0].expense,null);
  assert.equal(rows[1].expense,0);
  assert.deepEqual([...issues.offers],[offer]);
  assert.equal(issues.missing[0].row,1);
  assert.throws(() => parser.parseShowsJson([{ offerId: offer, shows: 1, clicks: 0 }], issues),
    err => err.code === 'MISSING_COLUMNS');
});


test('Excel error cells are not missing amounts', () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([shows, [offer, 1, 0, 0]]);
  sheet.D2 = { t: 'e', v: 0x07 };
  XLSX.utils.book_append_sheet(book, sheet, 'offers');
  const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  assert.throws(() => parser.parsePromotionPartial(bytes,'shows',true),
    err => err.code === 'INVALID_NUMBER' && err.field === 'expense' && err.row === 2);
});
