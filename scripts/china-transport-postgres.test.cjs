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
    const planning = loadModule("lib/procurement/china-plan.ts", {});
    const { deliveryPlan } = loadModule("lib/procurement/ved-arrival.ts", {"./china-plan":planning});
    const firstSent = { first_sent_to_ved_at:"2026-12-27T18:00:00Z", expected_arrival_date:"2026-12-31" };
    assert.equal(deliveryPlan({...firstSent, transport_mode:"container"}).label, "28.03.2027");
    assert.equal(deliveryPlan({...firstSent, transport_mode:"truck"}).label, "18.03.2027");
    for(const day of ["2027-03-01","2027-04-04"])assert.equal(deliveryPlan({...firstSent,transport_mode:"container",ved_forecast_date:day}).day,day);
    const importedOrder = {created_by_name:"Импорт внешних заказов",order_number:"AVD-746",expected_arrival_date:"2027-02-28"};
    assert.equal(deliveryPlan(importedOrder).label, "Февраль 2027 · ориентировочно");
    assert.equal(deliveryPlan({...importedOrder,actual_arrival_date:"2027-02-11"}).label,null);
    assert.equal(deliveryPlan({...importedOrder,ved_forecast_date:"2027-02-28"}).label,"28.02.2027");
    const repair = require("./ved-test-seed.cjs")(migration("20261228170200_ved_imported_arrivals.sql"),
      ["AVD-743|M-22B|50", "B00222|M-22", "AVD-746|M-11C|160", "A00111|M-11", "AVD-742", "AVD-743", "AVD-744", "AVD-745", "AVD-746", "AVD-747", "AVD-748"]);
    await db.exec(`
      alter table ved_orders add column created_at timestamptz, add column order_number text, add column actual_arrival_date date;
      insert into products(id,master_code,offer_id,is_active,supply_origin,name)
        select gen_random_uuid(),code,article,true,'own_import',article from
        (values('A00111','M-11'),('B00222','M-22')) as t(code,article);
      insert into china_calculation_items select gen_random_uuid(),r.id,p.id from china_calculation_runs r
        cross join products p where p.master_code in ('A00111','B00222');
      insert into ved_orders(id,order_number,created_by_name,created_at,workflow_status,actual_arrival_date)
        select gen_random_uuid(),'AVD-'||n,'Импорт внешних заказов','2026-10-21 01:00+00','ved_in_work',
          case when n=741 then date '2026-12-12' end from generate_series(741,749) n;
      insert into ved_order_items(ved_order_id,our_article_snapshot,status,quantity)
        select o.id,a,'active',q from ved_orders o join
        (values('AVD-746','M-11C',160),('AVD-743','M-22B',50),('AVD-746','M-11opt',20),
         ('AVD-749','M-22B',50),('AVD-746','SAMPLE-6',12)) t(n,a,q) on t.n=o.order_number;
    `);
    const readImports = async()=> (await db.query(`
      select p.master_code as code,proc_available_plan_inputs(i.calculation_run_id)->i.id::text as live,
        get_china_transport_plan_inputs(i.calculation_run_id)->i.id::text as confirmed
      from products p join china_calculation_items i on p.id=i.product_id
      where p.master_code in ('A00111','B00222') order by code`)).rows;
    const priorPlans = await readImports();
    assert.equal(priorPlans.length,2);
    await db.exec(repair);
    await db.exec(repair);
    assert.equal((await db.query("select count(*)::int as n from ved_orders where expected_arrival_date='2027-02-28'")).rows[0].n,7);
    assert.equal((await db.query("select count(*)::int as n from ved_order_items where our_article_snapshot in ('M-22B','M-11C','M-11opt','SAMPLE-6') and product_id is not null")).rows[0].n,2);
    for (const [i,row] of (await readImports()).entries()) {
      for (const kind of ["confirmed","live"]) {
        assert.deepEqual(priorPlans[i][kind].arrivals,[]);
        assert.deepEqual(row[kind].arrivals.map(a=>[a.units,a.day]),[[i===0?160:50,"2027-02-28"]]);
        assert.deepEqual({...row[kind],arrivals:[]},priorPlans[i][kind]);
      }
    }
    console.log("PASS imported deliveries, repeated migration, unchanged stock and sales, transport dates");
    await db.exec("update wb_finance_daily_snapshots set line_count=2 where snapshot_day=(select min(snapshot_day) from wb_finance_daily_snapshots)");
    assert.equal((await plan()).live.wb_sales_28_days,1);
    console.log("PASS renamed FBY, conflicts, blocked offers, returns, FBW coverage, model isolation, both plans");
    const assortment = require("./ved-test-seed.cjs")(migration("20261228180000_procurement_assortment.sql"),
      ["T00001", "SAMPLE-0", "aux-2", "T00007", "SAMPLE-1", "aux-5", "T00006", "SAMPLE-2", "aux-8", "T00005", "SAMPLE-3", "aux-11", "T00000", "SAMPLE-4", "aux-14", "aux-15", "T00004", "SAMPLE-5", "aux-18", "T00013", "SAMPLE-6", "aux-21", "T00016", "SAMPLE-7", "aux-24", "T00015", "SAMPLE-8", "aux-27", "T00014", "SAMPLE-9", "aux-30", "T00003", "SAMPLE-10", "aux-33", "T00002", "T00002", "T00011", "T00012", "T00010", "T00009", "T00008", "AVD-744", "AVD-746", "AVD-746|T00004|12", "AVD-746|T00013|12", "AVD-746|T00015|12", "AVD-746|T00014|12", "AVD-744|T00003|40"]);
    await db.exec(`
      insert into enot_finance_links(market,item,master_code,hidden)
        select 'wb',code,code,false from unnest(array['T00001','T00007','T00006','T00005','T00000',
           'T00004','T00013','T00016','T00015','T00014','T00003']) code;
      insert into products(id,master_code,offer_id,is_active,name) values
        (gen_random_uuid(),'T00001','Зубная щетка 1001',true,'Щётки'),
        (gen_random_uuid(),null,'Зубная щетка 5шт SAMPLE-0',true,'Щётки FBO'),
        (gen_random_uuid(),'T00005','Зубные щетки 5шт SAMPLE-3',true,'Уголь');
      insert into marketplace_listings values(true,false,'main','ozon','Зубные щетки 5шт SAMPLE-3','T00005',null);
      insert into ozon_sales_daily(product_id,sale_date,sales_quantity)
        select id,(now() at time zone 'Asia/Krasnoyarsk')::date-2,19 from products
        where offer_id in ('Зубная щетка 1001','Зубные щетки 5шт SAMPLE-3');
      insert into ved_order_items(ved_order_id,our_article_snapshot,status,quantity)
        select o.id,a,'active',q from ved_orders o join
        (values('AVD-746','SAMPLE-9',12),('AVD-746','SAMPLE-5',12),
         ('AVD-746','SAMPLE-8',12),('AVD-744','SAMPLE-10',40)) t(n,a,q) on t.n=o.order_number;
    `);
    const firstValue=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
    const countChina=()=>firstValue("select count(*)::int from proc_china_products");
    const original=await firstValue("select count(*)::int from products where is_active and supply_origin='own_import'");
    await db.exec("insert into enot_finance_links values ('ozon','box','T00002',false),('ozon','caps','T00011',false)");
    await db.exec(assortment);
    assert.equal(await firstValue("select source from proc_assortment where master_code='T00002'"),"stopped");
    assert.equal(await firstValue("select source from proc_assortment where master_code='T00011'"),"partner");
    await db.exec(assortment);
    assert.equal(await countChina(),original+11);
    const fresh=async()=>Object.values(await firstValue("select proc_available_plan_inputs(id) from china_calculation_runs limit 1"));
    const added=(await fresh()).filter(row=>row.master_code==='T00001');
    assert.equal(added.length,1);
    assert.equal(added[0].ozon_sales_28_days,19);
    assert.equal((await fresh()).find(row=>row.master_code==='T00005').ozon_sales_28_days,null);
    assert.equal((await fresh()).flatMap(row=>row.arrivals).filter(a=>a.day==='2027-02-28').reduce((n,a)=>n+a.units,0),88+210);
    assert.equal(await firstValue("select has_table_privilege('authenticated','proc_assortment_catalog','SELECT')"),false);
    assert.equal(await firstValue("select has_function_privilege('authenticated','proc_set_source(text,text,uuid,uuid,uuid)','EXECUTE')"),false);
    await db.exec("insert into products(id,master_code,offer_id,is_active,supply_origin) values(gen_random_uuid(),'NEW123','N',true,'own_import')");
    await db.exec(assortment);
    const catalog=async()=> (await db.query("select * from proc_assortment_catalog where code='NEW123'")).rows[0];
    const pending=await catalog();
    assert.equal(pending.source,'unknown');
    const applySource=(source,version,product=null)=>firstValue("select proc_set_source('NEW123',$1,$2,$3,$4)",[source,product,version,actor]);
    assert.equal(await applySource("china",null,id),false);
    assert.equal(await applySource("china",null,pending.options[0].id),true);
    assert.equal(await applySource("kit",null),false);
    assert.equal(await countChina(),original+12);
    const v=(await catalog()).version;
    for (const source of ["stopped","russia","kit","unknown"]) {
      assert.equal(await applySource(source,(await catalog()).version),true);
      assert.equal((await catalog()).source,source);
      assert.equal((await fresh()).some(r=>r.master_code==="NEW123"),false);
    }
    assert.equal(await applySource("china",v,pending.options[0].id),false);
    assert.equal(await countChina(),original+11);
    await db.exec(`
      insert into products(id,master_code,offer_id,is_active) values(gen_random_uuid(),'NEW123','N-alt',true);
      insert into china_calculation_items select gen_random_uuid(),r.id,p.id from china_calculation_runs r
        cross join proc_china_products p join proc_approved_imports a on a.code=p.master_code;
      alter table ozon_sales_daily add column cancelled_quantity integer default 0;
    `);
    const changed=await catalog();
    assert.equal(changed.options.length,2);
    let writes=0;
    const sourceAction=loadModule("app/zakup/reference/actions.ts",{
      "next/cache":{revalidatePath:()=>{}},
      "@/lib/procurement/packaging":{},
      "@/lib/procurement/access":{readProcurementAccess:async()=>access},
      "@/lib/enot-archive":{archivedCodes:async()=>new Set(["OLD123"])},
      "@/lib/supabase/admin":{createAdminClient:()=>({rpc:async(name,params)=>{
        assert.equal(name,"proc_set_source");
        assert.equal(params.p_actor,actor);
        writes++;
        return {data:await applySource(params.p_source,params.p_version,params.p_id)};
      }})},
    }).setProcurementSource;
    const assign=(code="NEW123")=>sourceAction(code,"china",changed.options[1].id,changed.version);
    access={canEdit:false,user:{id:actor}};
    assert.match(await assign(),/аналитик/);
    access.canEdit=true;
    assert.match(await assign("OLD123"),/архив/);
    assert.equal(writes,0);
    assert.equal(await assign(),"");
    assert.equal((await fresh()).filter(r=>r.master_code==="NEW123").length,1);
    assert.equal((await catalog()).product_id,changed.options[1].id);
    assert.match(await assign(),/изменилась/);
    def=await firstValue("select pg_get_functiondef('run_china_calculation_v9_preview()'::regprocedure)");
    const savedOzon=await firstValue((`with ${cte("procurement_products","ozon_sales")}
      ${cte("ozon_sales","wb_finance_fallback")} final as (select * from ozon_sales)
      select sales_quantity from final where master_code='T00001'`)
      .replaceAll("v_date_from","current_date-28").replaceAll("v_date_to","current_date"));
    assert.equal(savedOzon,19);
    const confirmedAdd=await db.query(`select p.master_code code,get_china_transport_plan_inputs(i.calculation_run_id)->i.id::text input
      from products p join china_calculation_items i on p.id=i.product_id join proc_approved_imports a on a.code=p.master_code`);
    assert.equal(confirmedAdd.rows.length,11);
    assert.equal(confirmedAdd.rows.flatMap(r=>r.input.arrivals).reduce((n,a)=>n+a.units,0),88);
    assert.equal(confirmedAdd.rows.find(r=>r.code==='T00001').input.weeks.reduce((n,x)=>n+x,0),19);
    assert.equal((await fresh()).find(r=>r.master_code==="T00013").physical_stock,7);
    await db.exec(`
      alter table ved_orders add column arrival_confirmed_at timestamptz, add column ved_responsible_user_id uuid;
      create table if not exists own_stock_snapshots(imported_at timestamptz,snapshot_date date);
      alter table ved_order_items add column if not exists moq_review_status text,add column if not exists moq_excess_review_required boolean,
        add column if not exists order_terms_confirmed_at timestamptz,add column if not exists order_terms_confirmed_by_user_id uuid,
        add column if not exists moq_confirmed_at timestamptz,add column if not exists moq_confirmed_by_user_id uuid,
        add column if not exists updated_at timestamptz,add column if not exists coverage_after_order_days numeric;
      create function ved_order_manager(uuid) returns text language sql as $$select 'Менеджер' where $1='${actor}'$$;
      create function update_ved_order_item_by_ved(p_item_id uuid,p_our_article text,p_unit_price_cny numeric,
       p_units_per_carton int,p_carton_volume_m3 numeric,p_carton_weight_kg numeric,p_incoterm text,p_port text,
       p_ved_comment text,p_actor_name text,p_actor_user_id uuid,p_actor_role text) returns jsonb language plpgsql as $$
       begin update ved_order_items set unit_price_cny=p_unit_price_cny where id=p_item_id; return '{"ok":true}';end $$;
    `);
    const supply=fs.readFileSync("supabase/migrations/20261228192000_ved_supply.sql","utf8");
    await db.exec(supply);await db.exec(supply);
    const order=await firstValue("insert into ved_orders(id,workflow_status,ved_responsible_user_id) values(gen_random_uuid(),'draft',$1) returning id",[actor]);
    const target=await firstValue("insert into ved_orders(id,workflow_status,selected_capacity_m3) values(gen_random_uuid(),'production_confirmed',0.5) returning id");
    const line=await firstValue("insert into ved_order_items(id,ved_order_id,product_id,status,order_quantity,moq_quantity,unit_price_cny,units_per_carton_snapshot,cartons,carton_weight_kg_snapshot,carton_volume_m3_snapshot) select gen_random_uuid(),$1,id,'active',3000,5000,3.5,100,30,5,0.2 from proc_china_products where master_code='T00001' returning id",[order]);
    const change=(kind,qty,note=null,dest=null,person=actor)=>db.query("select ved_supply_change($1,$2,$3,$4,$5,5000,$6,$7,$8)",[person,order,kind,line,qty,dest,note,JSON.stringify({qty:3000,moq:5000,price:3.5})]);
    const stage=status=>db.query("update ved_orders set workflow_status=$1 where id=$2",[status,order]);
    await stage("sent_to_ved");await stage("ved_in_work");
    await assert.rejects(stage("production_confirmed"),/MOQ/);
    await assert.rejects(change("terms",4000),/договорённость/);
    await assert.rejects(change("terms",4000,"Да",null,target),/прав/);
    await change("terms",4000,"Согласовано");
    await assert.rejects(change("terms",4500,"Да"),/изменились/);
    await db.query("select ved_save_audited($1,$2,$3)",[actor,line,JSON.stringify({price:3.3,note:"Скидка"})]);
    assert.equal(await firstValue("select count(*)::int from ved_supply_events where item_id=$1",[line]),2);
    assert.equal(await firstValue("select analyst_units from ved_order_items where id=$1",[line]),3000);
    await stage("production_confirmed");
    await change("hold",1500,"Завод");
    await assert.rejects(change("hold",1500,"Завод"));
    const cargo=async()=> (await fresh()).find(r=>r.master_code==="T00001").arrivals;
    assert.equal((await cargo()).reduce((s,r)=>s+r.units,0),4000);
    await stage("in_transit");
    await assert.rejects(change("dispatch",500,"",target),/превышены/);
    await db.query("update ved_orders set selected_capacity_m3=68 where id=$1",[target]);
    await change("dispatch",500,"",target);
    await assert.rejects(change("dispatch",1001,"",target));
    await db.query("update ved_orders set workflow_status='arrived',arrival_confirmed_at=now() where id=$1",[order]);
    await change("close",null);
    await assert.rejects(change("close",null));
    assert.deepEqual((await cargo()).map(x=>[x.kind,x.units]).sort(),[["bridge",2500],["ordered",500],["supplier",1000]]);
    await db.exec("insert into own_stock_snapshots(imported_at,snapshot_date) values(now()+interval '1 minute',current_date)");
    assert.deepEqual((await cargo()).map(x=>[x.kind,x.units]).sort(),[["ordered",500],["supplier",1000]]);
    await require("./ved-lifecycle.integration.cjs")(db,actor);
    const reviewedOffer = require("./ved-test-seed.cjs")(migration("20261228213000_ved_reviewed_offer.sql"),
      ["AVD-744|SAMPLE-10|40|T00003","T00003|aux-33"]);
    await db.exec(`
      create table enot_archive(master_code text, restored_at timestamptz);
      create table ozon_finance_costs(master_code text);
      create table ozon_finance_sku_map(master_code text, account_key text);
    `);
    const productCount=()=>firstValue("select count(*)::int from proc_china_products where master_code='T00003'");
    const linked=()=>firstValue("select max(p.offer_id) from ved_order_items i join proc_china_products p on p.id=i.product_id where i.our_article_snapshot='SAMPLE-10'");
    await db.exec(reviewedOffer);
    assert.equal(await productCount(),1);
    await db.exec(`
      delete from proc_assortment where master_code='T00003';
      update products set offer_id='aux-33' where master_code='T00003';
      insert into products(id,master_code,offer_id,is_active,name) values(gen_random_uuid(),'T00003','alt',true,'alias');
      update ved_order_items set product_id=null where our_article_snapshot='SAMPLE-10';
      insert into enot_archive values ('T00003',null);
    `);
    await db.exec(reviewedOffer);
    assert.equal(await productCount(),0);
    await db.exec("update enot_archive set restored_at=now()");
    await db.exec(reviewedOffer);
    await db.exec(reviewedOffer);
    assert.equal(await productCount(),1);
    assert.equal(await linked(),'aux-33');
    assert.deepEqual((await fresh()).find(r=>r.master_code==='T00003').arrivals.map(a=>a.units),[40]);
    await db.exec("update proc_assortment set source='partner', product_id=null where master_code='T00003'");
    await db.exec(reviewedOffer);
    assert.equal(await productCount(),0);
    await db.exec(`
      delete from proc_assortment where master_code='T00003';
      update products set is_active=false where master_code='T00003';
      update ved_order_items set product_id=(select id from products where master_code='T00007' limit 1)
        where our_article_snapshot='SAMPLE-10';
    `);
    await db.exec(reviewedOffer);
    assert.equal(await productCount(),0);
    await db.exec("update ved_order_items set product_id=null where our_article_snapshot='SAMPLE-10'");
    await db.exec(reviewedOffer);
    assert.equal(await linked(),'SAMPLE-10');
    assert.equal(await productCount(),1);
    assert.equal(await firstValue("select count(*)::int from products where master_code='T00003' and not is_active"),2);
    console.log("PASS reviewed import, duplicate offers, archive and analyst override");
    console.log("PASS VED quantities, MOQ, history, cargo transfer, closure, stock bridge");
    console.log("PASS assortment, 11 approvals, FBO alias, listing exclusions, inbound units, review, concurrency");
  } finally { await db.close(); }
})().catch(err => { console.error(err.message, err.code, err.where, err.position); process.exitCode = 1; });
