// Run against a fresh in-memory database with @electric-sql/pglite available.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
const { PGlite } = createRequire(import.meta.url)("@electric-sql/pglite");
const db = new PGlite();
let step;
try {
  await db.exec(`
create role anon;create role service_role;create role authenticated;
create schema auth;create schema storage;
create function auth.uid() returns uuid language sql as $$ select current_setting('test.actor')::uuid $$;
create table public.app_profiles(id uuid primary key,first_name text,last_name text,avatar_path text);
create table public.app_user_access(user_id uuid primary key,system_role text,is_blocked bool,admin_level text default 'none');
create table storage.buckets(id text primary key,name text,public bool,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(name text,bucket_id text,metadata jsonb);
create table public.app_notifications(recipient_id uuid,kind text,category text,title text,body text,href text,dedupe_key text,unique(recipient_id,dedupe_key));
`);
  for (const file of readdirSync("supabase/migrations")
    .filter((p) => p.includes("messenger") && p.endsWith(".sql"))
    .sort()) {
    step = file;
    await db.exec(readFileSync("supabase/migrations/" + file, "utf8"));
  }
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, id] of [a, b, c].entries())
    await db.exec(
      `insert into public.app_profiles values('${id}','User${i}','Panda',null);insert into public.app_user_access values('${id}','member',false);`,
    );
  async function act(id) {
    await db.exec(`set role authenticated; set test.actor='${id}'`);
  }
  await act(a);
  const call = async (op, args = {}) => {
    step = op;
    return (await db.query("select public.workspace_messenger_hub($1,$2) x", [op, JSON.stringify(args)]))
      .rows[0].x;
  };
  const chat = (
    await db.query("select public.workspace_chat_create_everyday($1,'Test', $2) c", [[b], randomUUID()])
  ).rows[0].c;
  assert.equal((await call("index")).chats[0].id, chat);
  await call("state", { value: "remote", note: "HQ" });
  await call("pulse", { chat });
  const send = (value, reply) => call("send", { chat, value, reply, request: randomUUID() });
  const { id } = await send("@User1 Panda старт");
  const args = { chat, id };
  await call("pin", args);
  await call("save", { ...args, value: "on", tag: "test" });
  await call("edit", { ...args, value: "@User1 Panda тест" });
  assert.equal((await call("versions", args)).length, 1);
  assert.equal((await call("search", { kind: "saved", q: "тест" }))[0].id, id);
  assert.equal((await call("page", { chat })).messages[0].pinned, true);
  await act(c);
  assert.equal((await call("search")).length, 0);
  for (const op of ["thread", "edit", "people", "page", "received", "send"])
    await assert.rejects(call(op, args), /Чат недоступен/);
  await act(b);
  assert.equal((await call("unread")).chats[0].latest, id);
  assert.equal((await call("search", { kind: "mentions" })).length, 1);
  assert.equal((await call("search", { kind: "saved" })).length, 0);
  await assert.rejects(call("edit", { ...args, value: "no" }), /Действие недоступно/);
  await call("received", args);
  await call("read", args);
  assert.ok((await call("people", args)).find((x) => x.id === b).at);
  const reply = await send("ответ", id);
  await act(a);
  assert.equal((await call("thread", args)).messages.length, 2);
  await call("decision", { chat, id: reply.id });
  await call("resolve", args);
  await assert.rejects(send("closed", id), /закрыто/);
  await call("kind", { chat, value: "channel" });
  await act(b);
  await assert.rejects(send("forbidden"), /недоступна/);
  await act(a);
  await call("role", { chat, user: b });
  await act(b);
  await send("permitted");
  await call("folder", { chat, value: "Test" });
  await call("archive", { chat });
  assert.equal((await call("index")).chats[0].archived, true);
  const due = new Date(Date.now() + 100000).toISOString();
  await call("schedule", { chat, value: "later", request: randomUUID(), due });
  await call("remind", { ...args, due });
  await db.exec(
    "reset role;update panda_messenger.queue set due=now();update panda_messenger.flags set remind_at=now() where remind_at is not null;",
  );
  await act(a);
  await call("unread");
  await call("unread");
  assert.equal((await call("search", { q: "later" })).length, 1);
  await call("delete", args);
  assert.equal((await call("search", { kind: "saved" })).length, 0);
  const direct = (
    await db.query("select public.workspace_chat_create_everyday($1,null,$2) c", [[b], randomUUID()])
  ).rows[0].c;
  assert.equal((await call("index")).chats.find((x) => x.id === direct).peer, b);
  assert.deepEqual(await call("common", { chat: direct }), [chat]);
  await act(c);
  await assert.rejects(call("common", { chat: direct }), /Чат недоступен/);
  await assert.rejects(call("unread_from", { chat, id }), /Чат недоступен/);
  await db.exec("reset role");
  await db.query("update public.app_user_access set admin_level='admin' where user_id=$1", [c]);
  await act(a);
  await call("unread_from", { chat, id: reply.id });
  assert.equal((await call("index")).chats.find((x) => x.id === chat).resume, reply.id);
  await call("resume", { chat, id: reply.id });
  assert.equal((await call("index")).chats.find((x) => x.id === chat).manual, false);
  await db.query("select public.workspace_chat_set_reaction($1,$2,'👌',true)", [chat, reply.id]);
  assert.deepEqual((await call("people", { chat, id: reply.id })).find((p) => p.id === a).reactions, ["👌"]);
  for (let i = 0; i < 2; i++) await call("report", { chat, id: reply.id, value: "Причина" });
  await db.exec("reset role");
  const reports = (await db.query("select * from app_notifications where kind='chat_report'")).rows;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].recipient_id, c);
  assert.equal(reports[0].href, "/messenger");
  assert.ok(!reports[0].body.includes("ответ"));
  await act(a);
  const request = randomUUID();
  const path = direct + "/" + a + "/" + request;
  await db.exec("reset role");
  await db.query(
    "insert into storage.objects(name,bucket_id,metadata) values ($1,'workspace-messenger',$2)",
    [path, { size: 1234 }],
  );
  await act(a);
  const attachment = { chat: direct, request, value: "", filename: "voice-123.webm", album: randomUUID() };
  const file = await call("send", attachment);
  assert.equal((await call("send", attachment)).id, file.id);
  assert.equal((await call("search", { kind: "voice" })).length, 1);
  await act(b);
  await call("listen", { chat: direct, id: file.id });
  assert.equal((await call("page", { chat: direct })).messages[0].listened, true);
  await assert.rejects(call("delete", { chat: direct, id: file.id }), /Действие недоступно/);
  await act(a);
  await call("delete", { chat: direct, id: file.id });
  assert.equal((await call("search", { kind: "files" })).length, 0);
  assert.equal((await call("page", { chat: direct })).messages[0].file_path, null);
  await call("alerts", { chat: direct, value: "mentions" });
  await act(b);
  await call("send", { chat: direct, value: "simple", request: randomUUID() });
  await act(a);
  assert.equal((await call("unread")).chats.find((x) => x.id === direct).muted, true);
  await act(b);
  await call("send", { chat: direct, value: "@User0 Panda", request: randomUUID() });
  await act(a);
  assert.equal((await call("unread")).chats.find((x) => x.id === direct).muted, false);
  await call("note", { value: "private", request: randomUUID() });
  assert.equal((await call("queue")).length, 1);
  await act(b);
  assert.equal((await call("queue")).length, 0);
  // Personal deletion is scoped to the viewer, including previews, unread counts and quotes.
  const personal = { chat: direct, request: randomUUID(), value: "@User0 Panda hidden-text" };
  const sent = await call("send", personal);
  const target = { chat: direct, id: sent.id };
  await call("pin", target);
  await act(c);
  await assert.rejects(call("hide", target), /Чат недоступен/);
  await act(a);
  await assert.rejects(call("hide", { chat, id: sent.id }), /Сообщение недоступно/);
  const getDirect = async () => (await call("index")).chats.find(x => x.id === direct);
  const beforeHide = await getDirect();
  assert.equal(beforeHide.preview, personal.value);
  await call("hide", target);
  await call("hide", target);
  const afterHide = await getDirect();
  assert.equal(afterHide.unread, beforeHide.unread - 1);
  assert.equal(afterHide.pin, null);
  assert.notEqual(afterHide.preview, personal.value);
  assert.notEqual((await call("unread")).chats.find(x => x.id === direct)?.latest, sent.id);
  assert.equal((await call("search", { q: "hidden-text" })).length, 0);
  assert.equal((await call("page", { chat: direct })).messages.some(m => m.id === sent.id), false);
  await assert.rejects(call("page", { chat: direct, target: sent.id }), /Сообщение недоступно/);
  await act(b);
  assert.equal((await getDirect()).preview, personal.value);
  assert.equal((await call("search", { q: "hidden-text" })).length, 1);
  await call("send", { ...personal, value: "reply", reply: sent.id, request: randomUUID() });
  assert.equal((await call("page", { chat: direct })).messages[0].quote.id, sent.id);
  await act(a);
  assert.equal((await call("page", { chat: direct })).messages[0].quote, null);

  const groupId = randomUUID();
  const photo = "groups/" + a + "/" + groupId + ".jpg";
  const canAccess = async write => (await db.query("select public.workspace_group_photo_access($1,$2) ok", [photo, write])).rows[0].ok;
  const createGroup = () => db.query("select public.workspace_chat_create_everyday($1,'Photo',$2,$3) g", [[b], groupId, photo]);
  assert.equal(await canAccess(true), true);
  await assert.rejects(createGroup(), /Фото группы недоступно/);
  await db.exec("reset role");
  await db.query("insert into storage.objects(name,bucket_id) values($1,'workspace-group-photos')", [photo]);
  await act(c);
  assert.equal(await canAccess(true), false);
  await assert.rejects(createGroup(), /Фото группы недоступно/);
  await act(a);
  assert.equal((await createGroup()).rows[0].g, groupId);
  assert.equal((await createGroup()).rows[0].g, groupId);
  assert.equal(await canAccess(true), false);
  await act(c);
  assert.equal(await canAccess(false), false);
  await act(b);
  assert.equal(await canAccess(false), true);
  assert.equal((await call("index")).chats.find(x => x.id === groupId).avatar_path, photo);
  await call("leave", { chat: groupId });
  assert.equal(await canAccess(false), false);
  await call("leave", { chat });
  await assert.rejects(call("search", { chat }), /Чат недоступен/);
  await db.exec("reset role;set role anon");
  await assert.rejects(call("index"), /permission denied/);
  console.log(
    "Messenger migrations, authorization, history, receipts, threads, personal deletion, group photos, moderation and scheduling passed",
  );
} catch (e) {
  console.error(step, e.message, e.where, e.detail, e.hint);
  process.exitCode = 1;
} finally {
  await db.close();
}
