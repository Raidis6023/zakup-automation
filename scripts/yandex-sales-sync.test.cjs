const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

// Execute the actual route handlers against isolated, paginated fixtures.
function load(file, fetch, imports = {}) {
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function("exports", "require", "fetch", "process", js)(
    exports,
    (key) => {
      if (key === "node:crypto") return require(key);
      assert.ok(Object.hasOwn(imports, key), key);
      return imports[key];
    },
    fetch,
    { env: { SUPABASE_INTERNAL_URL: "https://test.invalid", SUPABASE_SECRET_KEY: "test" } },
  );
  return exports;
}

async function test() {
  const offers = Array.from({ length: 49 }, (_, i) => "Товар, арт. " + i);
  offers.push(...Array.from({ length: 14 }, (_, i) => "match-" + i));
  const cards = offers.map((offer_id, i) => ({ id: i + 1, offer_id, master_code: "code-" + i }));
  const products = cards.slice(49).map((c, i) => ({ ...c, id: "p" + (100 + i) }));
  products.unshift({ id: "p099", offer_id: "other-offer", master_code: cards[0].master_code });
  const db = { yandex_sales_sync_runs:[], products, yandex_products: cards, yandex_orders: [] };
  let writes = 0,incremental=false;
  const keys = { yandex_sales_sync_runs:"id", products: "id", yandex_products: "id", yandex_orders: "order_id",
    yandex_returns: "return_id", yandex_order_items: "item_key", yandex_return_items: "item_key" };
  async function fetch(input, opts) {
    const url = new URL(input);
    const name = url.pathname.split("/").pop();
    const q = url.searchParams;
    if (name === "orders") {
      const { dateTo,dateFrom } = JSON.parse(opts.body);
      if(incremental){
        assert.equal(dateTo,dateFrom);
        return Response.json({result:{orders:[{id:500,status:'DELIVERED',creationDate:dateTo,
         items:[{shopSku:offers[0],marketSku:'1',count:1,warehouse:{id:1,name:'Test'}}]}]}});
      }
      return Response.json({ result: { orders: offers.map((shopSku, i) => ({
        id: 100 + i, status: "DELIVERED", creationDate: dateTo,
        items: [{ shopSku, marketSku: String(i + 1), count: 2, warehouse: {id: 1, name: "Test"} }],
      })) } });
    }
    if (name === "returns") return Response.json({ result: { returns: [{
      id: 88, orderId: 100, returnType: "RETURN", refundStatus: "REFUNDED",
      items: [{ shopSku: offers[0], marketSku: "1", count: 1 }],
    }] } });
    assert.equal(url.hostname, "test.invalid");
    if (opts.method === "POST" || opts.method === "PATCH") {
      writes++;
      const body = JSON.parse(opts.body);
      if (name === "yandex_sales_sync_runs") {
        if (opts.method === "POST") db[name] = [{ id: "run", ...body }];
        else Object.assign(db[name][0], body);
        return Response.json(db[name]);
      }
      assert.equal(q.get("on_conflict"), keys[name]);
      db[name] = body;
      return Response.json([]);
    }
    if (name === "yandex_sales_sync_runs"&&q.get("order")==="created_at.desc") return Response.json(db[name]);
    const key = keys[name];
    assert.equal(q.get("order"), key + ".asc");
    assert.ok(q.get("select").split(",").includes(key));
    if (name.endsWith("_items")) assert.equal(q.get("last_sync_run_id"), "eq.run");
    const rows = [...db[name]].sort((a,b) => a[key] < b[key] ? -1 : 1);
    const start = q.has(key) ? 1 + rows.findIndex(r => "gt." + r[key] === q.get(key)) : 0;
    const page = rows.slice(start, start + 11);
    const count = opts.headers.Prefer === "count=exact" ? rows.length : "*";
    return Response.json(page, { headers: { "content-range": (page.length ? "0-" + (page.length-1) : "*") + "/" + count } });
  }
  const helper = "lib/yandex/sync-rows.ts";
  const deps = {
    "@/lib/yandex/sync-rows": load(helper, fetch),
    "@/lib/integrations/secrets": { getIntegrationSecret: async () => "123" },
    "@/lib/supabase/server-credentials": { getSupabaseServerUrl: () => "https://test.invalid", getSupabaseServerSecretKey: () => "test" },
    "next/server": { NextResponse: Response },
  };
  const route = load("app/api/yandex/sales/route.ts", fetch, deps);
  const pre = await (await route.GET()).json();
  assert.equal(pre.preflight_ok, true, pre.error);
  assert.equal(pre.yandex_only_skus.length, 49);
  assert.equal(writes, 0);
  const saved = await (await route.POST()).json();
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.order_items_saved, 63);
  assert.equal(saved.return_items_saved, 1);
  for (const row of [...db.yandex_order_items, ...db.yandex_return_items]) {
    const i = offers.indexOf(row.shop_sku);
    assert.equal(row.yandex_product_id, i+1);
    assert.equal(row.master_code, cards[i].master_code);
    assert.equal(row.product_id, i < 49 ? null : products[i-48].id);
  }
  const preview = load("app/api/yandex/sales/daily-preview/route.ts", fetch, deps);
  const result = await (await preview.GET(new Request("https://test.invalid/?includeRows=1"))).json();
  assert.equal(result.preview_ok, true, JSON.stringify(result.checks || result.error));
  assert.equal(result.daily_rows.length, 63);
  assert.equal(result.daily_rows.reduce((n,r) => n+r.ordered_quantity, 0), 126);
  assert.equal(result.daily_rows.reduce((n,r) => n+r.returned_quantity, 0), 1);
  const old=db.yandex_sales_sync_runs[0],end=old.date_to;
  const yesterday=new Date(Date.parse(end)-86400000).toISOString().slice(0,10);
  old.date_to=yesterday;
  for(const row of db.yandex_orders)row.raw_payload.creationDate=yesterday;
  incremental=true;
  const refresh=await (await route.GET()).json();
  assert.equal(refresh.preflight_ok,true,refresh.error);
  assert.equal(refresh.window_orders_received,64);
  incremental=false;
  old.date_to=end;
  const previous = writes;
  products.push({ ...products[1], id: "p999" });
  assert.equal((await route.POST()).status, 409);
  products.pop();
  products[1].master_code = "different";
  assert.equal((await route.POST()).status, 409);
  products[1].master_code = cards[49].master_code;
  cards[0].master_code = null;
  assert.equal((await route.POST()).status, 409);
  cards.shift();
  assert.equal((await route.POST()).status, 409);
  assert.equal(writes, previous);
  const incomplete = load(helper, async () => Response.json([], {headers: {"content-range": "*/1"}}));
  await assert.rejects(incomplete.readSyncRows("https://test.invalid", "test", "products", "id"), /Количество строк/);
  console.log("PASS YM: 63 offers, 49 marketplace-only, complete pagination, daily totals, returns and conflict protection");
}
test().catch(e => {console.error(e);process.exitCode = 1;});
