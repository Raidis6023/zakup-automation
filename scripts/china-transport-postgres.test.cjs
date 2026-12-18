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
      "supabase/migrations/20261218153000_delete_procurement_draft.sql",
      "supabase/migrations/20261218153000_delete_procurement_draft.sql",
      "supabase/migrations/20261215082000_procurement_packaging_updated_at.sql",
    ]) {
      process.stdout.write(file + "\n");
      await db.exec(fs.readFileSync(file, "utf8"));
    }
    const assert = require("node:assert/strict");
    const id = "12345678-0000-0000-0000-000000000001";
    const actor = "12345678-1111-1111-1111-000000000002";
    const remove = async (user = actor) => (await db.query(
      "select public.delete_procurement_draft($1,$2) as removed", [id, user])).rows[0].removed;
    await db.query("insert into ved_orders(id,created_by_user_id,preparation_department,workflow_status) values ($1,$2,'procurement','draft')", [id,actor]);
    await db.query("insert into ved_order_items(ved_order_id) values ($1)", [id]);
    await db.exec("set role authenticated");
    await assert.rejects(remove(), {code:"42501"});
    await db.exec("reset role");
    assert.equal(await remove(id), false, "Foreign draft");
    await db.query("update ved_orders set preparation_department='ved' where id=$1",[id]);
    assert.equal(await remove(), false, "Other department");
    await db.query("update ved_orders set preparation_department='procurement',workflow_status='sent_to_ved' where id=$1",[id]);
    assert.equal(await remove(), false, "Already sent");
    await db.query("update ved_orders set workflow_status='draft',first_sent_to_ved_at=now() where id=$1",[id]);
    assert.equal(await remove(), false, "Previously sent");
    await db.query("update ved_orders set first_sent_to_ved_at=null where id=$1",[id]);
    await db.exec("create table draft_lock(order_id uuid references ved_orders(id))");
    await db.query("insert into draft_lock values ($1)",[id]);
    await assert.rejects(remove(), {code:"23503"});
    const items = async () => (await db.query("select id from ved_order_items where ved_order_id=$1",[id])).rows;
    assert.equal((await items()).length,1,"Item removal rolled back");
    await db.exec("delete from draft_lock; set role service_role");
    assert.equal(await remove(), true);
    await db.exec("reset role");
    assert.equal((await items()).length,0);
    assert.equal(await remove(), false);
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
  } finally { await db.close(); }
})().catch(err => { console.error(err.message, err.code, err.where, err.position); process.exitCode = 1; });
