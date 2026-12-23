const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function compile(file, imports = {}) {
  const {outputText} = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  });
  const result = {};
  new Function("exports", "require", outputText)(result, name => imports[name] ?? require(name));
  return result;
}

test("Clear includes earlier pages, protects later notifications and other users", async () => {
  const latest = "12345678-0123-4567-9876-123456789012";
  const rows = Array.from({length: 90}, (_, created_at) => ({recipient_id:"user", id:"old", created_at, dismissed_at:null}));
  rows.push({recipient_id:"user", id:latest, created_at:90, dismissed_at:null},
    {recipient_id:"user", id:"new", created_at:91, dismissed_at:null},
    {recipient_id:"other", id:"foreign", created_at:12, dismissed_at:null});
  const admin = {from(table) {
    assert.equal(table, "app_notifications");
    let selected = rows;
    let patch;
    return {
      select() { return this; },
      update(values) { patch = values; return this; },
      eq(key, value) { selected = selected.filter(row => row[key] === value); return this; },
      is(key, value) { return this.eq(key, value); },
      maybeSingle() { return {data:selected[0]}; },
      lte(key, value) {
        for (const row of selected) if (row[key] <= value) Object.assign(row, patch);
        return {error:null};
      },
    };
  }};
  const {POST} = compile("app/api/home/clear-notifications/route.ts", {
    "@/lib/supabase/server": {createClient: () => ({auth:{getClaims: () => ({data:{claims:{sub:"user"}}})}})},
    "@/lib/supabase/admin": {createAdminClient: () => admin},
  });
  const request = user => new Request("https://example.test/api/home/clear-notifications", {
    method: "POST", body: JSON.stringify({user, latest}),
  });
  assert.equal((await POST(request("other"))).status, 400);
  assert.equal((await POST(request("user"))).status, 200);
  assert.deepEqual(rows.filter(row => !row.dismissed_at).map(row => row.id), ["new","foreign"]);
});

test("Linked photos use the same ENOT only, including cards without a SKU", async () => {
  const allowed = "ozon:AVA-1952";
  const admin = {
    rpc: () => ({data:[
      {marketplace:"ozon",item:"AVA-1952",enot:"0119KV",sku:null},
      {marketplace:"yandex_market",item:"AVA-1953",enot:"011FOU"},
    ]}),
    from(table) {
      return {
        select() { return this; },
        in(key, codes) { assert.deepEqual(codes, ["0119KV"]); return this; },
        eq() { return this; },
        limit() {
          return {data:table === "yandex_products" ? [
            {master_code:"0119KV",raw_data:{pictures:["https://photos.example/1952.jpg"]}},
            {master_code:"011FOU",raw_data:{pictures:["https://photos.example/1953.jpg"]}},
          ] : []};
        },
      };
    },
  };
  const {addLinkedProductPhotos} = compile("lib/products/catalog-photos.ts", {
    "@/lib/supabase/admin": {createAdminClient: () => admin},
    "@/lib/integrations/secrets": {},
    "./catalog-photo-urls": compile("lib/products/catalog-photo-urls.ts"),
  });
  const photos = {[allowed]: ["https://photos.example/original.jpg"]};
  await addLinkedProductPhotos("ozon", [allowed, "ozon:AVA-1953"], photos);
  assert.deepEqual(photos, {[allowed]: ["https://photos.example/original.jpg","https://photos.example/1952.jpg"]});
});
