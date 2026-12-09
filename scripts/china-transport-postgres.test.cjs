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
    ]) {
      process.stdout.write(file + "\n");
      await db.exec(fs.readFileSync(file, "utf8"));
    }
  } finally { await db.close(); }
})().catch(err => { console.error(err.message, err.code, err.where, err.position); process.exitCode = 1; });
