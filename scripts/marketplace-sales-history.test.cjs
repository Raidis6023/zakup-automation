const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const XLSX = require("xlsx");
const { PGlite } = require("@electric-sql/pglite");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

function loadParser(file, dependencies = {}) {
  const { outputText } = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = { exports: {} };
  const requireDependency = name => dependencies[name] ?? require(name);
  new Function("require", "module", "exports", outputText)(requireDependency, result, result.exports);
  return result.exports;
}

const marketplace = loadParser("lib/marketplace-sales/excel.ts");
const { parseWbSalesHistoryExcel } = loadParser("lib/wildberries/sales-history-excel.ts", {
  "../marketplace-sales/excel": marketplace,
});

function workbook(name, rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(book, { type: "array", bookType: "xlsx" });
}

test("Ozon and Yandex template preserves dates, seller articles and separate quantities", () => {
  const file = workbook(marketplace.SALES_SHEET, [
    marketplace.SALES_HEADERS,
    ["08.11.2026", "000123", 14, 2, null],
    [46335, "ITEM-B", 0, null, 3],
  ]);

  const report = marketplace.parseMarketplaceSalesExcel(file);
  assert.deepEqual(report.rows, [{
    sale_day: "2026-11-08", seller_article: "000123", sold_units: 14, returned_units: 2, cancelled_units: null,
  }, {
    sale_day: "2026-11-09", seller_article: "ITEM-B", sold_units: 0, returned_units: null, cancelled_units: 3,
  }]);
  assert.equal(report.days, 2);
  assert.equal(report.sold, 14);

  const repeated = workbook(marketplace.SALES_SHEET, [
    marketplace.SALES_HEADERS, ["08.11.2026", "000123", 14], ["2026-11-08", "000123", 12],
  ]);
  assert.throws(() => marketplace.parseMarketplaceSalesExcel(repeated), /повторяет/);
  const invalid = workbook(marketplace.SALES_SHEET, [
    marketplace.SALES_HEADERS, ["31.11.2026", "000123", 14],
  ]);
  assert.throws(() => marketplace.parseMarketplaceSalesExcel(invalid), /Строка 2/);
});

test("Existing WB report accepts negative net buyouts", () => {
  const file = workbook("report", [
    ["Бренд", "День", "Артикул продавца", "Выкупили, шт.", "К перечислению за товар, руб.",
      "Заказано, шт.", "Сумма заказов минус комиссия WB, руб."],
    ["", 46334, "WB-01", -2, -88, 1, 44],
  ]);
  const report = parseWbSalesHistoryExcel(file);
  assert.equal(report.dateFrom, "2026-11-08");
  assert.equal(report.buyouts, -2);
  assert.equal(report.orders, 1);
});

test("Excel records are isolated by marketplace and cabinet with repeatable imports", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
    await db.exec(read("supabase/migrations/20261210063121_wb_sales_history.sql"));
    await db.exec(read("supabase/migrations/20261210065735_marketplace_sales_excel_daily.sql"));
    await db.exec("set role service_role;");
    const write = `insert into public.marketplace_sales_excel_daily
      (marketplace,account_name,sale_day,seller_article,sold_units,source_file)
      values ($1,$2,'2026-11-08','0001',$3,'sales.xlsx')
      on conflict (marketplace,account_key,sale_day,seller_article)
      do update set account_name=excluded.account_name,sold_units=excluded.sold_units`;
    await db.query(write, ["ozon", "Кабинет А", 3]);
    await db.query(write, ["ozon", "кабинет а", 4]);
    await db.query(write, ["ozon", "Кабинет Б", 6]);
    await db.query(write, ["yandex_market", "Кабинет А", 7]);
    const { rows } = await db.query(`select marketplace, sold_units
      from marketplace_sales_excel_daily order by marketplace,sold_units`);
    assert.deepEqual(rows, [
      { marketplace: "ozon", sold_units: 4 },
      { marketplace: "ozon", sold_units: 6 },
      { marketplace: "yandex_market", sold_units: 7 },
    ]);
    await db.exec("reset role; set role authenticated;");
    await assert.rejects(db.query("select * from marketplace_sales_excel_daily"), { code: "42501" });
  } finally {
    await db.close();
  }
});

test("All three recurring jobs write sales independently from the Excel archives", () => {
  const jobs = JSON.parse(read("infra/scheduler/jobs.json"));
  for (const route of ["/api/ozon/daily-sync", "/api/yandex/daily-sync", "/api/china/wb-operational-sales-sync"]) {
    assert.ok(jobs.some(job => job.path === route), route);
  }
  assert.match(read("app/api/ozon/daily-sync/route.ts"), /"apply_ozon_daily_sync",\s*\{[^}]*p_sales_rows:\s*salesData.rows/);
  assert.match(read("app/api/yandex/daily-sync/route.ts"), /"\/api\/yandex\/sales\/daily-sync"/);
  assert.match(read("app/api/yandex/sales/daily-sync/route.ts"), /replace_yandex_sales_daily/);
  assert.match(read("app/api/china/wb-operational-sales-sync/route.ts"), /from\("wb_sales_event_history"\)/);
});

test("Coverage distinguishes missing dates, zero-sales syncs and Excel-only dates", async () => {
  const { summarizeCoverage } = loadParser("lib/marketplace-sales/coverage.ts");
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create table ozon_sales_daily(sale_date date);
      create table yandex_sales_daily(sale_date date);
      create table wb_sales(sale_date timestamptz);
      create table ozon_sales_sync_runs(date_from date,date_to date,status text,completed_days integer);
      create table yandex_sales_sync_runs(date_from date,date_to date,status text,unmatched_order_items integer,unmatched_return_items integer);
      create table china_wb_operational_days(sale_day date);
      create table china_wb_feed_days(sale_day date);
      grant select on all tables in schema public to service_role;
    `);
    for (const migration of [
      "20261210063121_wb_sales_history.sql",
      "20261210065735_marketplace_sales_excel_daily.sql",
      "20261210073348_marketplace_sales_history_days.sql",
    ]) {
      await db.exec(read("supabase/migrations/" + migration));
    }
    await db.exec(`
      insert into ozon_sales_daily values ('2026-03-01'),('2026-03-01');
      insert into ozon_sales_sync_runs values
        ('2026-03-03','2026-03-04','success',2), ('2026-03-05','2026-03-06','success',1);
      insert into yandex_sales_daily values ('2026-03-02');
      insert into yandex_sales_sync_runs values
        ('2026-03-04','2026-03-04','success',1,0), ('2026-03-05','2026-03-05','success',0,0);
      insert into wb_sales values ('2026-03-01 11:00:00+00');
      insert into china_wb_operational_days values ('2026-03-03');
      insert into china_wb_feed_days values ('2026-03-04');
      insert into wb_sales_excel_daily
        (account_scope,sale_day,seller_article,buyout_units,buyout_payout_rub,order_units,orders_net_commission_rub,source_file)
        values ('ip','2026-03-02','WB1',1,22,1,22,'wb.xlsx'), ('ip','2026-03-03','WB1',1,22,1,22,'wb.xlsx');
      insert into marketplace_sales_excel_daily
        (marketplace,account_name,sale_day,seller_article,sold_units,source_file)
        values ('ozon','Кабинет А','2026-03-07','O1',0,'ozon.xlsx'),
               ('ozon','Кабинет А',(now() at time zone 'Asia/Krasnoyarsk')::date,'O1',1,'ozon.xlsx');
      set role service_role;
    `);
    const { rows: [{ coverage }] } = await db.query("select public.get_marketplace_sales_history_days() as coverage");
    assert.equal(coverage.from, "2026-03-01");
    assert.ok(coverage.days.every(row => row.day <= coverage.through));
    const [ozon, wb, yandex] = summarizeCoverage({ ...coverage, through: "2026-03-07" });
    assert.deepEqual(ozon.present, [
      { from: "2026-03-01", to: "2026-03-01" },
      { from: "2026-03-03", to: "2026-03-04" },
      { from: "2026-03-07", to: "2026-03-07" },
    ]);
    assert.deepEqual(ozon.missing, [
      { from: "2026-03-02", to: "2026-03-02" },
      { from: "2026-03-05", to: "2026-03-06" },
    ]);
    assert.equal(wb.presentCount, 4);
    assert.deepEqual(wb.excelOnly, ["2026-03-02"]);
    assert.equal(yandex.presentCount, 2);
    assert.equal(yandex.missingCount, 5);
    await db.exec("reset role; set role authenticated;");
    await assert.rejects(db.query("select public.get_marketplace_sales_history_days()"), { code: "42501" });
  } finally {
    await db.close();
  }
});

test("Native Ozon product report imports daily deliveries, order-date returns and cancellations", () => {
  const { parseNativeMarketplaceSalesExcel } = loadParser("lib/marketplace-sales/native-excel.ts", {
    "./excel": marketplace,
  });
  const file = workbook("По товарам", [
    ["Продавец: ХоумУют"],
    ["Товары", "Артикул", "День", "Продажи"],
    [null, null, null, "Доставлено\nтоваров", "Возвращено товаров (на дату заказa)", "Возвращено товаров (на дату заказа)",
      "Отменено товаров (на дату отмены)", "Отменено товаров (на\nдату заказа)"],
    ["Итого и среднее", "–", "–", 8, 999, 3, 5, 2],
    ["Товар A", "00001", "2026-09-03", 5, 999, 1, 60, 2],
    ["Тот же артикул", "00001", "2026-09-03", 3, 999, 2, 60, 0],
  ]);
  assert.deepEqual(parseNativeMarketplaceSalesExcel(file, "ozon").rows, [
    { sale_day: "2026-09-03", seller_article: "00001", sold_units: 8, returned_units: 3, cancelled_units: 2 },
  ]);
});

test("Native Yandex report filters by order date and keeps a partial return on the same order", () => {
  const { parseNativeMarketplaceSalesExcel } = loadParser("lib/marketplace-sales/native-excel.ts", {
    "./excel": marketplace,
  });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Отчёт о заказах за период: 03.09.2026 - 14.09.2026"],
    ["Названия магазинов: ХоумУют FBY, ХоумУют FBS"],
  ]), "Сводка");
  const delivered = ["S1", "O1", "10.09.2026", "SKU-1", "Доставлен покупателю", 2, "11.09.2026", "2026-09-11 13:15:00"];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["ID магазинов", "Номер заказа", "Дата оформления", "Ваш SKU", "Статус товара", "Доставлено или возвращено",
      "Дата доставки заказа", "Статус изменен"],
    delivered,
    delivered,
    ["S1", "O1", "10.09.2026", "SKU-1", "Возврат принят на складе", 1, "11.09.2026", "2026-10-12 13:00:00"],
    ["S1", "O2", "02.09.2026", "SKU-1", "Доставлен покупателю", 5, "12.09.2026", "2026-09-12 12:00:00"],
    ["S1", "O3", "10.09.2026", "SKU-1", "Отменён", 4, null, "2026-09-10 13:00:00"],
  ]), "Транзакции по заказам и товарам");
  const file = XLSX.write(book, { type: "array", bookType: "xlsx" });
  assert.deepEqual(parseNativeMarketplaceSalesExcel(file, "yandex_market").rows, [
    { sale_day: "2026-09-10", seller_article: "SKU-1", sold_units: 3, returned_units: 1, cancelled_units: 4 },
  ]);
});
