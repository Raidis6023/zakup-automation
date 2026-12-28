const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { PGlite } = require("@electric-sql/pglite");

test("current stock includes linked cards on every marketplace and marketplace statuses are independent", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create table product_article_statuses(master_code text, status text);
      insert into product_article_statuses values ('A1','FBS'),('B1','Выводится из продажи');
      create table products(id uuid, master_code text, offer_id text, name text, main_photo_url text, ozon_product_id bigint);
      insert into products values
        ('00000000-0000-0000-0000-000000000001','A1','O1','В наличии',null,10),
        ('00000000-0000-0000-0000-000000000002','B1','O2','Нулевой остаток',null,20),
        ('00000000-0000-0000-0000-000000000003','C1','C1','Только наш склад',null,null);
      create function ozon_finance_stock_summary()
      returns table(product_id uuid, ozon_stock bigint, main_stock bigint, ox_stock bigint)
      language sql as 'select id,0::bigint,case when master_code in (''A1'',''C1'') then 5 else 0 end::bigint,0::bigint from public.products';
      create table wb_sync_state(sync_key text,last_snapshot_id text,last_success_at timestamptz);
      insert into wb_sync_state values ('stocks','current',now());
      create table wb_stock_product_snapshots(snapshot_id text,nm_id bigint,stock_count integer);
      insert into wb_stock_product_snapshots values ('current',111,0),('current',222,0),('current',333,6),('old',222,9);
      create table yandex_stock_sync_runs(id uuid,status text,snapshot_date date,created_at timestamptz);
      create table yandex_stock_snapshots(sync_run_id uuid,offer_id text,available integer);
      create table yandex_products(offer_id text, master_code text, market_sku bigint, raw_data jsonb);
      insert into yandex_products values ('Y1','A1',6,'{"offer":{"name":"ЯМ"}}'),('Y2','B1',7,'{}');
      create table ozon_finance_sku_map(account_key text,offer_id text,sku text);
      insert into ozon_finance_sku_map values ('main','O1','999');
      create table marketplace_listings(marketplace text,account_key text,external_id text,master_code text,seller_article text);
      insert into marketplace_listings values ('wildberries','main','111','A1','WB1'),('wildberries','main','222','B1','WB2');
      create table wb_finance_daily_snapshots(snapshot_day date,source_run_day date,line_count integer);
      create table wb_finance_daily_lines(snapshot_day date,source_run_day date,payload jsonb);
      grant select on all tables in schema public to service_role;
    `);
    await db.exec(fs.readFileSync(path.resolve(__dirname, "../supabase/migrations/20261211110000_sku_list_live_catalog.sql"), "utf8"));
    await db.exec("set role service_role;");
    async function catalog() {
      const { rows } = await db.query("select sku_list_live_catalog() as cards");
      return rows[0].cards;
    }
    const before = await catalog();
    assert.deepEqual(before.map(card => [card.marketplace,card.item]), [
      ["ozon","O1"],["warehouse","C1"],["wildberries","111"],["wildberries","333"],["yandex_market","Y1"],
    ]);
    assert.ok(before.filter(card => card.enot === "A1").every(card => card.flags.includes("FBS")));
    await db.query("select sku_list_set_discontinued('A1','ozon',true)");
    const after = await catalog();
    assert.deepEqual(after.filter(card => card.enot === "A1").map(card => [card.marketplace,card.status]), [
      ["ozon","Выводится из продажи"],["wildberries","Активный"],["yandex_market","Активный"],
    ]);
    await db.exec("reset role;");
    await db.exec(`
      insert into wb_finance_daily_snapshots values ('2026-09-10','2026-09-20',2),('2026-09-11','2026-09-20',2);
      insert into wb_finance_daily_lines values
        ('2026-09-10','2026-09-20','{"nmId":111,"sellerOperName":"Продажа","docTypeName":"Продажа","retailAmount":160,"quantity":2}'),
        ('2026-09-10','2026-09-20','{"nmId":111,"sellerOperName":"Возврат","docTypeName":"Возврат","retailAmount":80,"quantity":1}'),
        ('2026-09-11','2026-09-20','{"nmId":111,"sellerOperName":"Продажа","docTypeName":"Продажа","retailAmount":200,"quantity":1}');
      set role service_role;
    `);
    const { rows: [{ report }] } = await db.query("select sku_list_wb_finance('2026-09-10','2026-09-11') as report");
    assert.deepEqual(report, { covered: 1, rows: [{ item: "111", revenue: 80, purchases: 1 }] });
    await db.exec("reset role; set role authenticated;");
    await assert.rejects(db.query("select sku_list_live_catalog()"), { code: "42501" });
  } finally {
    await db.close();
  }
});

test("Ozon buyouts use saved sales and returns, with verified realization taking precedence per day", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create table ozon_finance_sync_days(account_key text, day date, active_run_id text);
      create table ozon_finance_accruals(account_key text, day date, run_id text, accrued_category text, raw jsonb);
      create table ozon_finance_sku_map(account_key text, sku text, offer_id text);
      create table ozon_finance_buyout_coverage(account_key text, day date, source text);
      create table ozon_finance_buyouts_daily(account_key text,sale_date date,sku text,buyout_units integer,return_units integer,source text);
      insert into ozon_finance_sku_map values ('main','101','O1'),('main','102','O1'),('other','101','OTHER');
      insert into ozon_finance_sync_days values
        ('main','2026-11-01','active'),('main','2026-11-02','verified'),
        ('main','2026-11-03','empty'),('main','2026-11-04','missing-quantity'),('other','2026-11-05','other');
      insert into ozon_finance_accruals values
        ('main','2026-11-01','active','POSTING','{"posting":{"products":[
          {"sku":101,"quantity":3,"commission":{"sale_amount":{"amount":"50"}}},
          {"sku":102,"quantity":2,"commission":{"seller_price":{"amount":"200"}}}
        ]}}'),
        ('main','2026-11-01','active','POSTING','{"posting":{"products":[
          {"sku":101,"quantity":-1,"commission":{"sale_price":{"amount":"-100"},"seller_price":{"amount":"100"}}},
          {"sku":101,"quantity":9,"delivery":{"total_accrued":{"amount":"-50"}}}
        ]}}'),
        ('main','2026-11-01','superseded','POSTING','{"posting":{"products":[{"sku":101,"quantity":999,"commission":{"sale_amount":{"amount":"50"}}}]}}'),
        ('main','2026-11-02','verified','POSTING','{"posting":{"products":[{"sku":101,"quantity":999,"commission":{"sale_amount":{"amount":"50"}}}]}}'),
        ('main','2026-11-04','missing-quantity','POSTING','{"posting":{"products":[{"sku":101,"commission":{"sale_amount":{"amount":"50"}}}]}}');
      insert into ozon_finance_buyout_coverage values ('main','2026-11-02','realization_report');
      insert into ozon_finance_buyouts_daily values
        ('main','2026-11-02','101',4,1,'realization_report'),
        ('main','2026-11-02','101',999,0,'verified_actual_buyouts');
      grant select on all tables in schema public to service_role;
    `);
    await db.exec(fs.readFileSync(path.resolve(__dirname, "../supabase/migrations/20261211120000_sku_list_ozon_buyouts.sql"), "utf8"));
    await db.exec("set role service_role;");
    async function buyouts(from, to) {
      const { rows } = await db.query("select sku_list_ozon_buyouts($1,$2) as report", [from, to]);
      return rows[0].report;
    }
    assert.deepEqual(await buyouts("2026-11-01", "2026-11-05"), {
      covered: 3, rows: [{ item: "O1", purchases: 7 }],
    });
    assert.deepEqual(await buyouts("2026-11-03", "2026-11-03"), { covered: 1, rows: [] });
    assert.deepEqual(await buyouts("2026-11-04", "2026-11-05"), { covered: 0, rows: [] });
    await db.exec(`reset role;
      alter table ozon_finance_sku_map add column master_code text;
      insert into ozon_finance_sku_map(account_key,sku) values ('main','9000100'),('main','9000101'),('main','9000102'),('main','9000103');
      create table products(id integer,ozon_product_id bigint,offer_id text,master_code text,is_active boolean default true);
      create table marketplace_listings(marketplace text,account_key text,external_id text,master_code text,is_active boolean);
      create table enot_finance_links(market text,item text,master_code text,hidden boolean);
      create table ozon_fbo_replenishment_runs(id int,created_at timestamptz,status text);
      create table ozon_fbo_replenishment_items(calculation_run_id int,ozon_sku text,product_id int);
      insert into products values (1,9000104,'1001','T00001'),(2,9000105,'2 шт','T00006'),
        (3,9000106,'5 шт','T00005'),(4,9000107,'10 шт','T00007');
      insert into ozon_fbo_replenishment_runs values(1,now(),'success');
      insert into ozon_fbo_replenishment_items values(1,'101',1),(1,'101',1),(1,'102',1);
      create function sku_list_live_catalog() returns jsonb language sql as
         'select jsonb_agg(offer_id) from public.ozon_finance_sku_map';
      grant select on all tables in schema public to service_role;`);
    const resolver=fs.readFileSync("supabase/migrations/20261228190000_ozon_resolved_skus.sql","utf8");
    await db.exec(require("./ved-test-seed.cjs")(resolver,["9000100", "9000104|T00001", "9000101", "9000105|T00006", "9000102", "9000106|T00005", "9000103", "9000107|T00007"]));
    await db.exec("set role service_role");
    assert.deepEqual((await buyouts("2026-11-01","2026-11-05")).rows,[{item:"1001",purchases:7}]);
    await db.exec("reset role;insert into ozon_fbo_replenishment_items values(1,'101',2);update ozon_finance_sku_map set master_code='OTHER' where sku='102'");
    assert.deepEqual((await buyouts("2026-11-01","2026-11-05")).rows,[{item:"O1",purchases:7}]);
    await db.exec("delete from ozon_fbo_replenishment_items");
    assert.deepEqual((await db.query("select master_code from ozon_resolved_skus where length(sku)>5 order by master_code")).rows.map(x=>x.master_code),["T00001","T00005","T00006","T00007"]);
    await db.exec("reset role; set role authenticated;");
    await assert.rejects(db.query("select * from ozon_resolved_skus"),{code:"42501"});
    await assert.rejects(db.query("select sku_list_ozon_buyouts('2026-11-01','2026-11-01')"), { code: "42501" });
  } finally {
    await db.close();
  }
});
