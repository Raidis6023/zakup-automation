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
      "supabase/migrations/20261215082000_procurement_packaging_updated_at.sql",
    ]) {
      process.stdout.write(file + "\n");
      await db.exec(fs.readFileSync(file, "utf8"));
    }
    const assert = require("node:assert/strict");
    const id = "12345678-0000-0000-0000-000000000001";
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
