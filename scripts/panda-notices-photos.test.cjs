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

test("Legacy clear cannot dismiss pending or unread notifications",async()=>{
 const {POST}=compile("app/api/home/clear-notifications/route.ts",{
  "@/lib/supabase/server":{createClient:()=>({auth:{getClaims:()=>({data:{claims:{sub:"user"}}})}})}
 });
 assert.equal((await POST(new Request("https://example.test/api/home/clear-notifications",{method:"POST"}))).status,410);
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
