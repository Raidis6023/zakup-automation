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
