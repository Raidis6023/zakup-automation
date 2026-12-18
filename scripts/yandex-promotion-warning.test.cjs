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
const warnings = loadTs('lib/yandex/promotion-warning.ts', {});
const parser = loadTs('lib/yandex/campaign-metrics.ts', { '../ozon/campaign-metrics': metrics });
const day = '2026-11-23', offer = 'Тестовые капсулы';
const shows = ['Ваш SKU', 'Показы товаров с бустом', 'Клики по товарам с бустом', 'Расчётные расходы на буст, ₽'];
const sales = ['Ваш SKU', 'Показы товара с бустом', 'Клики по товару с бустом', 'Расходы на буст, ₽'];

function workbook(rows, header = shows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows]), 'Отчёт по товарам');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

function fixture(bytes, { kind = 'shows', nativeWarning = false, failJobWrite = false, concurrentSave = false, failFirstUpsert = false } = {}) {
  const job = { day, kind, status: 'requested', report_id: 'local-report', error: null, ...(nativeWarning ? { warning: null } : {}) };
  const daily = new Map(), events = [];
  const db = { from(table) {
    let update, fields;
    const filters = new Map();
    function result() {
      if (table === 'yandex_promotion_jobs') {
        if (!nativeWarning && update && Object.hasOwn(update,'warning')) throw new Error('Unknown column warning');
        if (concurrentSave && update?.status === 'complete') {
          Object.assign(job, { status: 'complete', error: 'other-worker-result' });
        }
        if (![...filters].every(([k,v]) => job[k] === v)) return { data: null };
        if (failJobWrite && update?.status === 'complete') return { error: new Error('Write failed') };
        Object.assign(job, update);
        return { data: fields && fields !== '*' ? Object.fromEntries(fields.split(',').map(k => [k, job[k]])) : { ...job } };
      }
      if (table === 'yandex_promotion_control') return { data: {} };
      return { data: null };
    }
    return {
      select(v) { fields = v; return this }, eq(k,v) { filters.set(k,v); return this },
      is(k,v) { filters.set(k,v); return this }, update(v) { update = v; return this },
      gte() { return this }, limit() { return this }, order() { return this }, or() { return this }, lte() { return this },
      abortSignal() { return this }, async maybeSingle() { return result() }, async single() {
        const r = result();
        return r.data || r.error ? r : { error: new Error('Expected one matching row') };
      },
      then(resolve, reject) {
        const answer=result();
        if(table==='yandex_promotion_jobs'&&!update&&filters.get('status')==='complete')
          return Promise.resolve({data:answer.data?[answer.data]:[]}).then(resolve,reject);
        return Promise.resolve(answer).then(resolve,reject);
      },
      async insert(row) { events.push(row); return {} },
      async upsert(rows) {
        if (failFirstUpsert) { failFirstUpsert = false; return { error: new Error('Insert failed') }; }
        if (!nativeWarning && rows.some(row => row.expense === null)) return { error: new Error('NOT NULL expense') };
        for (const row of rows) daily.set(row.offer_id,row);
        return {};
      },
    };
  } };
  const fetch = async url => {
    if(url.toString().endsWith('/v2/campaigns/fixture'))return Response.json({campaign:{business:{id:123}}});
    if(url.toString().includes('/shows-boost/generate'))return Response.json({result:{reportId:'local-report'}});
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
    '../../../../lib/yandex/promotion-warning': warnings,
  }, fetch);
  return { run: scheduled => worker.advancePromotion(undefined, scheduled),
    repair: () => worker.advancePromotion({recheckFrom:'2026-11-01'},true),
    change: data=>{bytes=data;}, job, daily, events };
}

for (const nativeWarning of [false, true]) {
  test('scheduled shows preserve missing costs, counts and warnings on the ' + (nativeWarning ? 'migrated' : 'original') + ' schema', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ['SKU-' + i, 3, 0, i]);
    rows.push([offer, 1, null, null], [offer, 3, 1, 1.5]);
    const work = fixture(workbook(rows), { nativeWarning });
    const res = await work.run(true);
    assert.equal(res.phase, 'saved');
    assert.equal(res.rows, 21);
    assert.equal(work.job.status, 'complete');
    const summary = { code: 'MISSING_EXPENSE', missing_rows: 1, missing_offers: 1, offers: [{ offer_id: offer, row: 22 }] };
    const missing = { offer_id: offer, expense: null, views: 4, clicks: null, carts: null, orders: null, revenue: null };
    assert.deepEqual(warnings.readPromotionWarning(work.job), { ...summary, metrics: nativeWarning ? [] : [missing] });
    if (nativeWarning) {
      assert.equal(work.job.error, null);
      assert.deepEqual(work.job.warning, summary);
      assert.deepEqual(work.daily.get(offer), { ...missing, day, kind: 'shows' });
    } else {
      assert.equal(Object.hasOwn(work.job, 'warning'), false);
      assert.equal(work.daily.has(offer), false);
    }
    assert.equal(work.daily.get('SKU-0').expense, 0);
    assert.equal(work.events[0].details.valid_offers, 20);
    assert.deepEqual(work.events[0].details.warning, summary);
    assert.equal((await work.run(true)).phase, 'idle');
  });

  test('a clean terminal job clears previous warnings on the ' + (nativeWarning ? 'migrated' : 'original') + ' schema', async () => {
    const work = fixture(workbook([[offer, 1, 0, 0]]), { nativeWarning });
    if (nativeWarning) work.job.warning = { code: 'MISSING_EXPENSE' };
    work.job.error = 'earlier attempt';
    assert.equal((await work.run(true)).phase, 'saved');
    assert.equal(work.daily.get(offer).expense, 0);
    assert.equal(work.job.error, null);
    assert.equal(warnings.readPromotionWarning(work.job), null);
  });
}

test('a lost completion race cannot overwrite the winner with a failed job', async () => {
  const work = fixture(workbook([[offer, 1, null, null]]), { concurrentSave: true });
  assert.equal((await work.run(true)).diagnostic_code, 'DATABASE');
  assert.equal(work.job.status, 'complete');
  assert.equal(work.job.error, 'other-worker-result');
});

test('a failed daily write retains its report ID and can finish on retry', async () => {
  const work = fixture(workbook([[offer, 2, null, null], ['known', 1, 1, 3]]), { failFirstUpsert: true });
  assert.equal((await work.run(true)).diagnostic_code, 'DATABASE');
  assert.equal(work.job.status, 'failed');
  assert.equal(work.job.report_id, 'local-report');
  assert.equal(warnings.readPromotionWarning(work.job), null);
  assert.equal((await work.run(true)).phase, 'saved');
  assert.equal(work.daily.size, 1);
  assert.equal(warnings.readPromotionWarning(work.job).metrics[0].views, 2);
});

test('incomplete jobs ignore markers and malformed warning data cannot become successful empty metrics', () => {
  const summary = { code: 'MISSING_EXPENSE', missing_rows: 1, missing_offers: 1, offers: [{ offer_id: offer, row: 22 }] };
  const marker = warnings.encodePromotionWarning(summary, [
    { offer_id: offer, expense: null, views: 1, clicks: null, carts: null, orders: null, revenue: null },
  ]);
  const invalid = marker.replace('"views":1', '"views":"broken"');
  assert.throws(() => warnings.readPromotionWarning({ status: 'complete', kind: 'shows', error: invalid }));
  assert.equal(warnings.readPromotionWarning({ status: 'failed', kind: 'shows', error: invalid }), null);
  assert.equal(warnings.readPromotionWarning({ status: 'complete', kind: 'sales', error: invalid }), null);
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

for(const nativeWarning of [false,true]){
 test('a repair preserves published data until a complete replacement exists, native='+nativeWarning,async()=>{
  const f=fixture(workbook([[offer,5,1,null],['paid',6,3,90]]),{nativeWarning});
  assert.equal((await f.run(true)).phase,'saved');
  assert.equal((await f.repair()).phase,'requested');
  assert.equal(f.job.status,'complete');
  assert.equal(warnings.readPromotionWarning(f.job).recheck.id,'local-report');
  f.change(workbook([[offer,5,1,14],['paid',6,3,12]]));
  assert.equal((await f.repair()).phase,'saved');
  assert.equal(f.daily.get('paid').expense,90);
  assert.equal(f.daily.get(offer).expense,14);
  assert.equal(warnings.readPromotionWarning(f.job),null);
 });
 test('repeated missing costs cool down without clearing the old data, native='+nativeWarning,async()=>{
  const f=fixture(workbook([[offer,5,1,null],['paid',6,3,90]]),{nativeWarning});
  await f.run(true);await f.repair();
  assert.equal((await f.repair()).phase,'checked');
  assert.equal((await f.repair()).phase,'idle');
  assert.equal(warnings.readPromotionWarning(f.job).recheck.state,'still_missing');
  assert.equal(f.job.status,'complete');assert.equal(f.daily.get('paid').expense,90);
 });
}
