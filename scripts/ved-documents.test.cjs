const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const ts = require("typescript");

function load(path, imports = {}) {
  const js = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const out = {};
  new Function("exports", "require", js)(out, (k) => {
    assert.ok(Object.hasOwn(imports, k), k);
    return imports[k];
  });
  return out;
}
const model = load("lib/ved-documents/model.ts");
test("Added date is independent of edits, with folders first and unknown dates last", () => {
  const early = "2026-12-11T00:00:00Z", late = "2026-12-20T11:00:00Z";
  const items = [
    { name: "A", parent: null, size: 1, added: late, updated: early },
    { name: "B", parent: null, size: 2, added: early, updated: late },
    { name: "C", parent: null, size: 3, added: null, updated: early },
    { name: "D", parent: null, size: null, added: null },
    { name: "E", parent: null, size: null, added: late },
  ];
  const names = dir => model.rows(items, null, "folder", "", "added", dir).map(t => t.name);
  assert.deepEqual(names(1), ["E", "D", "B", "A", "C"]);
  assert.deepEqual(names(-1), ["E", "D", "A", "B", "C"]);
});

test("Legacy upload dates use storage metadata only for visible files", async () => {
  const id = randomUUID(), folder = randomUUID(), added = "2026-12-11T12:00:00Z";
  let unavailable = false;
  const admin = {
    rpc: async () => ({ data: [{ id, size: 30 }, { id: folder, size: null }] }),
    storage: { from: () => ({ list: async () => unavailable ? { error: true } :
      { data: [{ name: id, created_at: added }, { name: randomUUID(), created_at: added }] } }) },
  };
  const api = load("app/api/ved-documents/route.ts", {
    "@/lib/ved-documents/model": model,
    "@/lib/ved-calculation/server-access": {
      requireVedAccess: async () => ({ admin, user: { id: randomUUID() }, canEdit: false }),
    },
  });
  const list = async () => (await (await api.GET(new Request("http://localhost/"))).json()).items;
  assert.deepEqual((await list()).map(t => t.added), [added, null]);
  unavailable = true;
  assert.deepEqual((await list()).map(t => t.added), [null, null]);
});

test("XLSX preview keeps a picture in a row without text and preserves cell formatting", async () => {
  const { Workbook } = require("exceljs");
  const { workbookLayout } = load("app/ved/documents/workbook-layout.ts");
  const source = new Workbook();
  const sheet = source.addWorksheet("Items");
  sheet.getColumn(1).width = 20;
  sheet.getColumn(2).width = 25;
  sheet.getRow(2).height = 90;
  sheet.getRow(6).height = 96;
  sheet.getCell("A2").value = "Sample";
  sheet.getCell("A2").alignment = { horizontal: "center", vertical: "middle" };
  sheet.getCell("B2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF123456" } };
  const image = source.addImage({
    extension: "png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  sheet.addImage(image, {
    tl: { nativeCol: 1, nativeRow: 5, nativeColOff: 9525, nativeRowOff: 19050 },
    ext: { width: 100, height: 120 },
  });
  sheet.addImage(image, { tl: { col: 1, row: 1 }, br: { col: 2, row: 2 } });
  const book = await new Workbook().xlsx.load(await source.xlsx.writeBuffer());
  const layout = workbookLayout(book, "Items", { s: { r: 0, c: 0 }, e: { r: 1, c: 1 } }, []);
  assert.deepEqual(layout.x.slice(0, 3), [0, 140, 315]);
  assert.equal(layout.y[6] - layout.y[5], 128);
  assert.equal(layout.styles[3].textAlign, "center");
  assert.equal(layout.styles[3].justifyContent, "center");
  assert.equal(layout.styles[4].backgroundColor, "#123456");
  assert.equal(layout.pictures.length, 2);
  assert.deepEqual(
    layout.pictures.map(({ left, top, width, height }) => [left, top, width, height]),
    [
      [141, 202, 100, 120],
      [140, 20, 175, 120],
    ],
  );
  assert.equal(layout.pictures[0].blob.type, "image/png");
});

test("VED file rules, paths, natural ordering and global search", () => {
  assert.ok(model.fileError("invalid/test.pdf", 100));
  assert.ok(model.fileError("abc.exe", 20));
  assert.ok(model.fileError("invoice.pdf", 0));
  assert.ok(model.fileError("invoice.pdf", 104857601));
  assert.equal(model.fileError("Счёт.XLSX", 104857600), "");
  const items = [
    { id: "1", parent: null, size: null, name: "AVD-11" },
    { id: "2", parent: null, size: null, name: "AVD-2" },
    { id: "3", parent: "1", size: 100, name: "Инвойс.pdf", star: true },
  ];
  assert.deepEqual(model.trail(new Map(items.map((x) => [x.id, x])), "1"), [items[0]]);
  assert.deepEqual(model.rows(items, null, "folder", "", "name", 1), [items[1], items[0]]);
  assert.deepEqual(model.rows(items, null, "folder", "ИНВОЙС", "name", 1), [items[2]]);
  assert.deepEqual(model.rows(items, null, "stars", "", "name", 1), [items[2]]);
});

test("VED API + migration: access, original bytes, isolation, versioning, moves and recovery", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
 create table storage.objects(bucket_id text, name text);
 grant usage on schema storage to service_role;
 grant select on storage.objects to service_role;
 alter table storage.objects enable row level security;
 create policy existing on storage.objects using (true);
 grant usage on schema storage to authenticated;
 grant select on storage.objects to authenticated;
 insert into storage.objects values ('ved-documents'),('other');`);
  const sql = readFileSync("supabase/migrations/20261221153000_ved_document_drive.sql", "utf8");
  // The deployment preflight checks the first and last lines before running SQL.
  assert.match(sql, /^begin;\r?\n/i);
  assert.match(sql, /\ncommit;(?:\r?\n)?$/i);
  await db.exec(sql);
  const purgeSql = readFileSync("supabase/migrations/20261222012835_ved_drive_file_purge.sql", "utf8");
  assert.match(purgeSql, /^begin;\r?\n/i);
  assert.match(purgeSql, /\ncommit;(?:\r?\n)?$/i);
  await db.exec(purgeSql);
  await db.exec("alter table storage.objects add column metadata jsonb; insert into storage.buckets(id) values ('workspace-messenger')");
  await db.exec(readFileSync("supabase/migrations/20261228191000_attachment_limits.sql","utf8"));
  const owner=randomUUID(),key=randomUUID();
  await db.query("insert into ved_upload_sessions(id,actor,name,bytes) values ($1,$2,'test.pdf',104857600)",[key,owner]);
  await assert.rejects(db.query("select ved_finish_upload($1,$2)",[owner,key]),/incomplete/);
  await db.query("insert into storage.objects values ('ved-documents',$1,'{\"size\":104857600}')",[key]);
  await db.exec("alter table storage.objects add column created_at timestamptz default now();grant select on storage.buckets to service_role");
  await db.exec(readFileSync("supabase/migrations/20261228193000_storage_report.sql","utf8"));
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select panda_storage_usage()"),/permission denied/);
  await db.exec("reset role;set role service_role");
  const stats=(await db.query("select panda_storage_usage() as usage")).rows[0].usage;
  assert.equal(stats.largest[0].bytes,104857600);
  assert.ok(!JSON.stringify(stats).includes(key));
  await assert.rejects(db.query("select ved_finish_upload($1,$2)",[randomUUID(),key]),/missing/);
  for(let i=0;i<2;i++)await db.query("select ved_finish_upload($1,$2)",[owner,key]);
  await db.exec("reset role");
  assert.equal((await db.query("select bytes from ved_drive_nodes where id=$1",[key])).rows[0].bytes,104857600);
  assert.equal((await db.query("select file_size_limit from storage.buckets where id='workspace-messenger'")).rows[0].file_size_limit,314572800);
  await db.query("delete from ved_drive_nodes where id=$1",[key]);
  const query = async (sql, params = []) => (await db.query(sql, params)).rows;
  assert.equal((await query("select public from storage.buckets where id='ved-documents'"))[0].public, false);
  await db.exec("set role authenticated");
  assert.deepEqual(await query("select bucket_id from storage.objects"), [{ bucket_id: "other" }]);
  await assert.rejects(query("select * from ved_drive_nodes"), /permission denied/);
  await assert.rejects(query("select ved_drive_list(null,true)"), /permission denied/);
  await assert.rejects(query("select ved_drive_purge(null,null,false)"), /permission denied/);
  await db.exec("reset role; set role service_role");
  const files = new Map();
  let storageUnavailable = false;
  const admin = {
    async rpc(fn, p) {
      const params = Object.values(p);
      try {
        return {
          data: (
            await query(
              "select " + fn + "(" + params.map((_, i) => "$" + (i + 1)).join(",") + ") as val",
              params,
            )
          )[0].val,
        };
      } catch (error) {
        return { error };
      }
    },
    from(table) {
      if(table==="ved_upload_sessions")return {insert:async row=>{
        await query("insert into ved_upload_sessions(id,actor,folder,name,bytes) values ($1,$2,$3,$4,$5)",[row.id,row.actor,row.folder,row.name,row.bytes]);
        return {error:null};
      }};
      assert.equal(table, "ved_drive_nodes");
      return {
        select: () => ({
          eq: (_, id) => ({
            is: () => ({
              maybeSingle: async () => ({
                data: (
                  await query("select name,bytes from ved_drive_nodes where id=$1 and deleted_at is null", [
                    id,
                  ])
                )[0],
              }),
            }),
          }),
        }),
      };
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, "ved-documents");
        return {
          createSignedUploadUrl(id,opts) {
            assert.equal(opts.upsert,false);
            return {data:{token:"signed-"+id}};
          },
          upload(id, bytes, opts) {
            assert.equal(opts.upsert, false);
            files.set(id, bytes);
            return {};
          },
          remove(ids) {
            if (storageUnavailable) return { error: new Error("Unavailable") };
            ids.forEach((id) => files.delete(id));
            return {};
          },
          download(id) {
            return { data: new Blob([files.get(id)]) };
          },
        };
      },
    },
  };
  const editor = randomUUID(),
    viewer = randomUUID();
  let actor = editor;
  class VedAccessError extends Error {
    constructor(status) {
      super();
      this.status = status;
    }
  }
  const api = load("app/api/ved-documents/route.ts", {
    "@/lib/ved-documents/model": model,
    "@/lib/ved-calculation/server-access": {
      VedAccessError,
      requireVedAccess(write) {
        if (!actor || (write && actor !== editor)) throw new VedAccessError(actor ? 403 : 401);
        return { admin, user: { id: actor }, canEdit: actor === editor };
      },
    },
  });
  const url = "http://localhost/api/ved-documents";
  const read = (id) => api.GET(new Request(url + (id ? "?id=" + id : "")));
  const list = async () => (await (await read()).json()).items;
  const post = (body, headers = {}) =>
    api.POST(
      new Request(url, {
        method: "POST",
        headers: { "x-panda-drive": "1", "content-type": "application/json", ...headers },
        body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
      }),
    );
  const change = async (data, status = 200) => {
    const res = await post(data),
      json = await res.json();
    assert.equal(res.status, status, JSON.stringify(json));
    return json.id;
  };
  const large={op:"beginUpload",size:104857600,name:"Big.xlsx",parent:null};
  actor=viewer;
  await change(large,403);
  actor=editor;
  await change({...large,size:104857601},400);
  const started=await (await post(large)).json();
  assert.equal(started.token,"signed-"+started.id);
  await change({op:"finishUpload",id:started.id},404);
  assert.equal((await list()).length,0);
  const root = await change({ op: "folder", name: "Supplier" });
  await change({ op: "folder", name: "supplier" }, 409);
  const child = await change({ op: "folder", name: "Заказ", parent: root });
  const item = async (id) => (await list()).find((t) => t.id === id);
  const version = (await item(root)).updated;
  const folderAdded = (await item(root)).added;
  assert.ok(Number.isFinite(Date.parse(folderAdded)));
  await change({ op: "move", id: root, parent: child, version }, 400);
  const original = Buffer.from([80, 75, 0, 255, 1]);
  const upload = (size = original.length) =>
    post(original, {
      "content-type": "application/octet-stream",
      "x-file-size": String(size),
      "x-folder": child,
      "x-file-name": encodeURIComponent("Расчёт.xlsx"),
    });
  assert.equal((await upload(original.length + 1)).status, 400);
  assert.equal(files.size, 0);
  const file = (await (await upload()).json()).id;
  assert.ok(file);
  const added = (await item(file)).added;
  assert.ok(Number.isFinite(Date.parse(added)));
  assert.equal((await upload()).status, 409);
  assert.equal(files.size, 1);
  const d = await read(file);
  assert.match(d.headers.get("content-disposition"), /^attachment/);
  assert.deepEqual(Buffer.from(await d.arrayBuffer()), original);
  await change({ op: "rename", id: file, name: "Файл.pdf", version: (await item(file)).updated }, 400);
  actor = viewer;
  await change({ op: "folder", name: "Bad" }, 403);
  assert.equal((await upload()).status, 403);
  await change({ op: "star", id: file });
  assert.equal((await item(file)).star, true);
  actor = null;
  assert.equal((await read(file)).status, 401);
  actor = editor;
  assert.equal((await item(file)).star, false);
  await change({ op: "trash", id: root, version });
  assert.equal((await read(file)).status, 404);
  assert.equal((await list()).length, 1);
  assert.equal((await upload()).status, 404);
  assert.equal(files.size, 1);
  actor = viewer;
  assert.deepEqual(await list(), []);
  actor = editor;
  await change({ op: "restore", id: root, version }, 409);
  await change({ op: "restore", id: root, version: (await item(root)).updated });
  assert.equal((await item(root)).added, folderAdded);
  await change({ op: "move", id: file, parent: null, version: (await item(file)).updated });
  assert.equal((await item(file)).added, added);
  assert.equal((await item(file)).parent, null);
  assert.deepEqual(Buffer.from(await (await read(file)).arrayBuffer()), original);
  const live = (await item(file)).updated;
  const purge = { op: "purge", id: file, version: live };
  await change(purge, 409);
  await change({ op: "trash", id: root, version: (await item(root)).updated });
  await change({ op: "purge", id: root, version: (await item(root)).updated }, 404);
  await change({ op: "trash", id: file, version: live });
  await change(purge, 409);
  purge.version = (await item(file)).updated;
  actor = viewer;
  await change(purge, 403);
  actor = editor;
  assert.equal(files.size, 1);
  storageUnavailable = true;
  await change(purge, 502);
  assert.equal((await item(file)).purging, true);
  assert.equal(files.size, 1);
  await change({ ...purge, op: "restore" }, 409);
  storageUnavailable = false;
  await change(purge);
  assert.equal(files.size, 0);
  assert.equal(await item(file), undefined);
  assert.deepEqual(await query("select * from ved_drive_stars where node_id=$1", [file]), []);
  assert.equal((await read(file)).status, 404);
  await change(purge, 404);
  assert.equal((await item(root)).trashed, true);
});
