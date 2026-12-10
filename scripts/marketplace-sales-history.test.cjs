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
