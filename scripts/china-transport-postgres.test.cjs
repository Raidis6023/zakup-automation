const fs = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");
(async () => {
  const db = new PGlite();
  try {
    for (const file of [
      "scripts/china-transport-fixture.sql",
      "supabase/migrations/20261112_ved_add_catalog_and_new_items_to_draft.sql",
      "supabase/migrations/20261112_ved_add_items_use_generated_totals.sql",
      "supabase/migrations/20261209_china_transport_planning.sql",
      "supabase/migrations/20261209_china_transport_planning.sql",
      "scripts/china-transport-acceptance.sql",
      "supabase/migrations/20261221092500_china_payload_seasons_archive.sql",
      "supabase/migrations/20261221092500_china_payload_seasons_archive.sql",
      "scripts/china-payload-acceptance.sql",
      "supabase/migrations/20261215082000_procurement_packaging_updated_at.sql",
    ]) {
      process.stdout.write(file + "\n");
      await db.exec(fs.readFileSync(file, "utf8"));
    }
    const assert = require("node:assert/strict");
    const id = "12345678-0000-0000-0000-000000000001";
    const actor = "12345678-1111-1111-1111-000000000002";
    const ts = require("typescript");
    const { createClient } = require("@supabase/supabase-js");
    const loadModule = (path, mocks = {}) => {
      const { outputText } = ts.transpileModule(fs.readFileSync(path, "utf8"), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      });
      const exports = {};
      new Function("require", "exports", outputText)(name => mocks[name], exports);
      return exports;
    };
    let access = null;
    let requests = 0;
    const refreshed = [];
    const client = createClient("https://test.invalid", "test", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        requests++;
        const url = new URL(input);
        const patch = JSON.parse(init.body);
        assert.equal(init.method, "PATCH");
        assert.equal(url.pathname, "/rest/v1/ved_orders");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          id: "eq." + id, created_by_user_id: "eq." + access.user.id,
          preparation_department: "eq.procurement", workflow_status: "eq.draft",
          first_sent_to_ved_at: "is.null", select: "id",
        });
        assert.deepEqual(Object.keys(patch).sort(), ["updated_at", "workflow_status"]);
        assert.equal(patch.workflow_status, "cancelled");
        // Execute the checked PostgREST request only in the local fixture.
        const result = await db.query(
          "update ved_orders set workflow_status=$1, updated_at=$2 where id=$3 and created_by_user_id=$4 " +
          "and preparation_department='procurement' and workflow_status='draft' and first_sent_to_ved_at is null returning id",
          [patch.workflow_status, patch.updated_at, id, access.user.id]);
        return Response.json(result.rows);
      } },
    });
    const { deleteDraft } = loadModule("app/zakup/order/draftActions.ts", {
      "next/cache": { revalidatePath: path => refreshed.push(path) },
      "@/lib/procurement/access": { readProcurementAccess: async () => access },
      "@/lib/supabase/admin": { createAdminClient: () => client },
    });
    const remove = () => deleteDraft(id);
    const stale = "Черновик уже удалён или передан в работу.";
    assert.match(await remove(), /прав/);
    access = { user: { id: actor }, canEdit: false };
    assert.match(await remove(), /прав/);
    access.canEdit = true;
    assert.match(await deleteDraft("wrong-id"), /Некорректный/);
    assert.equal(requests, 0);
    await db.query("insert into ved_orders(id,created_by_user_id,preparation_department,workflow_status) values ($1,$2,'procurement','draft')", [id,actor]);
    await db.query("insert into ved_order_items(ved_order_id) values ($1)", [id]);
    access.user.id = id;
    assert.equal(await remove(), stale, "Foreign draft");
    access.user.id = actor;
    await db.query("update ved_orders set preparation_department='ved' where id=$1",[id]);
    assert.equal(await remove(), stale, "Other department");
    await db.query("update ved_orders set preparation_department='procurement', workflow_status='sent_to_ved' where id=$1",[id]);
    assert.equal(await remove(), stale, "Already sent");
    await db.query("update ved_orders set workflow_status='draft',first_sent_to_ved_at=now() where id=$1",[id]);
    assert.equal(await remove(), stale, "Previously sent");
    await db.query("update ved_orders set first_sent_to_ved_at=null where id=$1",[id]);
    assert.equal(await remove(), "");
    assert.equal(await remove(), stale, "Already removed");
    assert.equal(requests, 6);
    assert.deepEqual(refreshed, Array(6).fill("/zakup/order"));
    const rows = await db.query("select workflow_status from ved_orders o join ved_order_items i on i.ved_order_id=o.id where o.id=$1", [id]);
    assert.deepEqual(rows.rows, [{ workflow_status: "cancelled" }]);
    await db.query("delete from ved_order_items where ved_order_id=$1", [id]);
    await db.query("update ved_orders set workflow_status='draft' where id=$1", [id]);
    assert.equal(await remove(), "", "Empty draft");
    const { visibleVedOrders, visibleVedOrdersQuery } = loadModule("lib/procurement/draft-visibility.ts");
    assert.equal(new URLSearchParams(visibleVedOrdersQuery).get("or"), "(" + visibleVedOrders + ")");
    assert.deepEqual(visibleVedOrders.split(",").sort(), [
      "workflow_status.neq.cancelled", "workflow_status.is.null",
      "preparation_department.neq.procurement", "preparation_department.is.null",
      "first_sent_to_ved_at.not.is.null", "created_by_user_id.is.null",
      'created_by_name.eq."Импорт внешних заказов"',
    ].sort());
    for (const path of ["app/ved/page.tsx", "app/ved-orders/[id]/page.tsx", "app/api/ved-orders/[id]/route.ts",
      "app/api/ved-orders/[id]/excel/route.ts", "app/api/ved-orders/[id]/sync-photos/route.ts",
      "app/api/ved-orders/[id]/excel-photo/[itemId]/route.ts"]) {
      assert.match(fs.readFileSync(path, "utf8"), /\bvisibleVedOrders(Query)?\b/, path);
    }
    console.log("PASS Закуп: закрытие своего черновика с позициями без изменения схемы");
    await db.query("insert into products (id, name) values ($1, 'Тест упаковки')", [id]);
    const packagingVersion = async () => (await db.query(
      "select procurement_packaging_updated_at::text as version from products where id=$1", [id]
    )).rows[0].version;
    assert.equal(await packagingVersion(), null);
    await db.query("update products set units_per_carton=12, transport_carton_volume_m3=.06 where id=$1", [id]);
    const first = await packagingVersion();
    assert(first);
    await db.query("update products set name='Другое название', units_per_carton=12 where id=$1", [id]);
    assert.equal(await packagingVersion(), first);
    await db.query("update products set units_per_carton=24 where id=$1", [id]);
    assert.notEqual(await packagingVersion(), first);
    console.log("PASS Закуп: дата упаковки обновляется при изменении короба, а не названия товара");
    await db.exec("create schema auth; create table auth.users(id uuid primary key);alter table products add column supply_origin text;");
    await db.exec(`create function ozon_finance_stock_summary() returns table(product_id uuid,ozon_stock bigint,main_stock bigint,ox_stock bigint) language sql as $$select id,3::bigint,null::bigint,4::bigint from products$$;
      create table wb_stock_product_snapshots(nm_id bigint,snapshot_id uuid,stock_count int);
      create table wb_sync_state(last_snapshot_id uuid,sync_key text,last_success_at timestamptz);
      create table yandex_stock_snapshots(offer_id text,sync_run_id uuid,available int);
      create table yandex_stock_sync_runs(id uuid,status text,snapshot_date date,created_at timestamptz);`);
    await db.exec(fs.readFileSync("supabase/migrations/20261224110000_demand_and_private_prices.sql","utf8"));
    await db.query("update products set supply_origin='own_import',is_active=true,master_code='SAMPLE' where id=$1",[id]);
    const save=async v=>db.query("select proc_save_packaging($1,$2,$3,'Test',$4) as item",[id,v,actor,JSON.stringify({units_per_carton:30})]);
    const before=await packagingVersion();
    assert.equal((await save(before)).rows[0].item.units_per_carton,30);
    assert.equal((await save(before)).rows[0].item,null);
    assert.equal((await db.query("select previous->>'units_per_carton' as old from proc_packaging_history")).rows[0].old,"24");
    assert.ok((await db.query("select * from proc_refresh_queue")).rows.length);
    assert.equal((await db.query("select has_table_privilege('authenticated','ved_price_trials','SELECT') as allowed")).rows[0].allowed,false);
    await db.exec("select proc_available_plan_inputs(id) from china_calculation_runs limit 1");
    const partial=(await db.query("select proc_available_plan_inputs(null) as items")).rows[0].items[id];
    assert.equal(partial.physical_stock,7);
    assert.equal(partial.cartonUnits,30);
    assert.equal(partial.weeks.length,4);
    console.log("PASS demand queue, transactional history, stale write protection and private trials");
    const migration = file => fs.readFileSync("supabase/migrations/" + file, "utf8").replaceAll("\r","");
    await db.exec(`
      alter table yandex_stock_snapshots add column master_code text, add column warehouse_id integer;
      create table yandex_products(offer_id text,master_code text,is_active boolean);
      create table enot_finance_links(market text,item text,master_code text,hidden boolean);
      alter table wb_orders add column order_date timestamptz;
      create table wb_finance_daily_snapshots(snapshot_day date primary key, source_run_day date,line_count int);
      create table wb_finance_daily_lines(snapshot_day date,source_run_day date,payload jsonb);
      update products set supply_origin='own_import' where master_code='ABCDEF';
    `);
    // The historical dump uses 21 spaces where the later live patch expects 22.
    await db.exec(migration("20261111_zakup_wb_feed_net_returns.sql")
      .replace(/^ {21}d\.units_per_carton$/gm,"                      d.units_per_carton"));
    // Apply just the function patches, not legacy table defaults or dashboard changes.
    await db.exec(migration("20261111_zakup_buffer_14_days.sql").split("ALTER TABLE")[0]);
    await db.exec(migration("20261111_china_90_day_stock_on_arrival.sql").split("ALTER TABLE")[0]);
    const operational = migration("20261112_china_wb_operational_sales_live.sql");
    await db.exec(operational.slice(operational.indexOf("DO $patch$")));
    await db.exec(migration("20261112_china_wb_finance_precedence.sql"));
    const patch = migration("20261228131000_china_fby_fbw.sql");
    await db.exec(patch);
    await db.exec(patch);
    await db.exec(`
      insert into marketplace_listings values
        (true,true,'main','yandex_market','previous','ABCDEF',null),
        (true,false,'main','yandex_market','blocked','ABCDEF',null);
      insert into yandex_products values ('current','ABCDEF',true),('blocked','ABCDEF',true),('conflict','ABCDEF',true);
      insert into enot_finance_links values ('ym','current','ABCDEF',false),('ym','conflict','SAMPLE',false);
      insert into yandex_sales_daily select sales_date_from,q,sku,code,wh from china_calculation_runs cross join
        (values (3,'previous','ABCDEF',147),(7,'current',null,147),(90,'current','SAMPLE',147),
        (100,'blocked','ABCDEF',147),(80,'current','ABCDEF',9999),(42,'conflict','ABCDEF',147)) t(q,sku,code,wh);
      insert into yandex_stock_sync_runs select gen_random_uuid(),'success',current_date,now();
      insert into yandex_stock_snapshots select 'current',id,qty,'ABCDEF',warehouse
        from yandex_stock_sync_runs cross join (values(14,147),(50,501),(99,9999)) t(qty,warehouse);
      insert into wb_finance_daily_snapshots select sales_date_from+n,current_date,1
        from china_calculation_runs cross join generate_series(0,27) n;
      insert into wb_finance_daily_lines
        select snapshot_day,source_run_day,jsonb_build_object('nmId',123,'quantity',case n when 0 then 12 when 14 then 1 else 150 end,
          'officeName',case when n in (0,14) then 'Склад WB' else 'Склад продавца' end,
          'docTypeName',case n when 14 then 'Возврат' else 'Продажа' end,'saleDt','2020-01-01')
        from wb_finance_daily_snapshots cross join china_calculation_runs
        cross join lateral (select snapshot_day-sales_date_from n) t;
    `);
    const plan = async () => (await db.query(`select proc_available_plan_inputs(calculation_run_id)->id::text as live,
      get_china_transport_plan_inputs(calculation_run_id)->id::text as confirmed from china_calculation_items`)).rows[0];
    const {live,confirmed} = await plan();
    assert.equal(live.yandex_sales_28_days,10);
    assert.equal(live.yandex_stock_quantity,14);
    assert.equal(live.wb_sales_28_days,11);
    assert.equal(live.ozon_sales_28_days,280);
    assert.deepEqual(live.weeks,[91,70,70,70]);
    assert.deepEqual(confirmed.weeks,live.weeks);
    // Execute the actual saved-run CTEs too, without needing inventory or VED orders.
    await db.exec("alter table yandex_sales_daily add column cancelled_quantity integer default 0");
    let def = (await db.query("select pg_get_functiondef('run_china_calculation_v9_preview()'::regprocedure) as body")).rows[0].body;
    const cte = (from,to) => def.slice(def.indexOf(from+" AS ("),def.indexOf(to+" AS ("));
    const savedQuery = () => db.query(`with procurement_products as (select master_code from products),
      ${cte("eligible_listings","ozon_sales")}
      ${cte("wb_finance_fallback","wb_cancelled")}
      ${cte("yandex_sales","own_stock")}
      ${cte("yandex_stock","active_ved")}
      result as (select y.sales_quantity ym,s.quantity stock,w.sales_quantity wb,w.returns_quantity refunds
        from yandex_sales y join wb_sales w using(master_code) join yandex_stock s using(master_code))
      select * from result`.replaceAll("v_date_from","(select sales_date_from from china_calculation_runs)")
        .replaceAll("v_date_to","(select sales_date_to from china_calculation_runs)")
        .replaceAll("v_wb_finance_run_day","null::date").replaceAll("v_wb_finance_days","'{}'::date[]")
        .replaceAll("v_yandex_run_id","(select id from yandex_stock_sync_runs)"));
    assert.deepEqual((await savedQuery()).rows,[{ym:10,stock:14,wb:11,refunds:1}]);
    await db.exec(`create table yandex_finance_daily_snapshots(snapshot_day date primary key, source_report_id uuid,
      captured_at timestamptz,line_count int,order_count int);
      insert into yandex_finance_daily_snapshots select sales_date_from+n,gen_random_uuid(),now(),1,1
        from china_calculation_runs cross join generate_series(0,27) n;`);
    const deliveries = migration("20261228144000_fby_confirmed_buyouts.sql");
    await db.exec(deliveries);
    await db.exec(deliveries);
    assert.equal((await plan()).live.yandex_sales_28_days,10);
    const state = async () => (await db.query("select proc_fby_state(sales_date_from,sales_date_to) s from china_calculation_runs")).rows[0].s;
    const revision = (await state()).revision;
    const publish = async () => (await db.query(`select proc_store_fby(sales_date_from,sales_date_to,$1,
      jsonb_build_array(jsonb_build_object('day',sales_date_to,'article','current','enot','ABCDEF','units',15),
       jsonb_build_object('day',sales_date_to,'article','blocked','enot','ABCDEF','units',100))) ok
      from china_calculation_runs`,[JSON.stringify(revision)])).rows[0].ok;
    assert.equal(await publish(),true);
    assert.equal((await state()).ready,true);
    assert.equal((await plan()).live.yandex_sales_28_days,15);
    assert.deepEqual((await plan()).confirmed.weeks,[81,70,70,85]);
    assert.deepEqual((await plan()).live.weeks,[81,70,70,85]);
    def = (await db.query("select pg_get_functiondef('run_china_calculation_v9_preview()'::regprocedure) as body")).rows[0].body;
    assert.deepEqual((await savedQuery()).rows,[{ym:15,stock:14,wb:11,refunds:1}]);
    await db.exec("delete from yandex_finance_daily_snapshots where snapshot_day=(select min(snapshot_day) from yandex_finance_daily_snapshots)");
    assert.equal(await state(),null);
    assert.equal(await publish(),false);
    assert.equal((await plan()).live.yandex_sales_28_days,10);
    const calls = [];
    let buyouts = 15, ready = false;
    const {refreshFbyDemand} = loadModule("lib/procurement/fby.ts",{
      "./china-data": {procurementDay: () => "2026-12-28"},
      "@/lib/supabase/admin": {createAdminClient: () => ({rpc:async (name,args)=>{
        assert.deepEqual([args.p_start,args.p_end],["2026-11-30","2026-12-27"]);
        if(name==="proc_fby_state")return {data:{revision,ready}};
        assert.equal(name,"proc_store_fby");
        calls.push(args.p_entries);
        return {data:true};
      }})},
      "@/lib/yandex/finance-cache": {readFinance:async (from,to,scheme,basis,include,collect)=>{
        assert.deepEqual([scheme,include],["fbo",false]);
        collect({day:to,article:"current",enot:"ABCDEF",units:15});
        return {scheme,rows:[{article:"current",master_code:"ABCDEF",buyouts}],daily:Array(28)};
      }},
    });
    assert.equal(await refreshFbyDemand(),true);
    assert.equal(calls[0][0].day,"2026-12-27");
    buyouts=16;
    await assert.rejects(refreshFbyDemand(),/расходятся/);
    ready=true;
    assert.equal(await refreshFbyDemand(),true);
    assert.equal(calls.length,1);
    await db.exec("update wb_finance_daily_snapshots set line_count=2 where snapshot_day=(select min(snapshot_day) from wb_finance_daily_snapshots)");
    assert.equal((await plan()).live.wb_sales_28_days,1);
    console.log("PASS renamed FBY, conflicts, blocked offers, returns, FBW coverage, model isolation, both plans");
  } finally { await db.close(); }
})().catch(err => { console.error(err.message, err.code, err.where, err.position); process.exitCode = 1; });
