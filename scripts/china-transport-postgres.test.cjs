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
  } finally { await db.close(); }
})().catch(err => { console.error(err.message, err.code, err.where, err.position); process.exitCode = 1; });
