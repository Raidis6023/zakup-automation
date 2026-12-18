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
  const group = async (op, args={}) => {
    step="group " + op;
    return (await db.query("select public.workspace_group_action($1,$2) x", [op,{ chat:groupId,...args }])).rows[0].x;
  };
  let topic;
  const discuss = async (op,args={}) => {
    step="discussion " + op;
    return (await db.query("select public.workspace_discussions($1,$2) x", [op,{chat:groupId,topic,...args}])).rows[0].x;
  };
  await act(a);
  await group("add",{members:[b,c]});
  const source=(await call("send",{chat:groupId,value:"public source",request:randomUUID()})).id;
  const reactCode = (code,enabled=true)=>db.query("select public.workspace_chat_set_reaction($1,$2,$3,$4)",[groupId,source,code,enabled]);
  const aliases={"🫡":"👍","🥰":"❤️","🤩":"🔥","😉":"👌","🥳":"👏"};
  const symbols=Array.from(readFileSync("app/messenger/pandaEmoji.ts","utf8").matchAll(/symbol: "([^"]+)"/g),m=>aliases[m[1]]??m[1]);
  assert.ok(symbols.length>100);
  for(const code of symbols) await reactCode(code);
  await reactCode("🤡",false);
  assert.equal((await call("people",{chat:groupId,id:source})).find(x=>x.id===a).reactions.length,symbols.length-1);
  await assert.rejects(reactCode("sticker"));
  const seed={title:"Topic",source,members:[b],path:"/orders/123",object:"Order"};
  await assert.rejects(discuss("create",{...seed,chat:direct}));
  await assert.rejects(discuss("create",{...seed,source:sent.id}));
  await assert.rejects(discuss("create",{...seed,path:"https://example.org"}));
  topic=(await discuss("create",seed)).id;
  await discuss("poll",{value:"Когда?",options:["Сегодня","Завтра"]});
  await act(c);
  assert.deepEqual(await discuss("list"),[]);
  assert.deepEqual(await discuss("linked",{path:seed.path}),[]);
  await assert.rejects(discuss("view"));
  await assert.rejects(discuss("reply",{value:"spoof"}));
  await assert.rejects(group("edit",{title:"spoof"}));
  await assert.rejects(group("add",{members:[a]}));
  await assert.rejects(db.query("select * from panda_messenger.topics"));
  await act(b);
  assert.equal((await discuss("list"))[0].unread,1);
  assert.equal((await call("index")).chats.find(x=>x.id===groupId).topic_unread,true);
  const poll=(await discuss("view",{read:true})).posts[0];
  assert.equal((await call("index")).chats.find(x=>x.id===groupId).topic_unread,false);
  assert.equal((await discuss("list"))[0].unread,0);
  // A user viewing the latest page must retain earlier unread replies.
  await act(a);
  for(let i=0;i<125;i++)await discuss("reply",{value:"Текст "+i});
  await act(b);
  assert.equal((await discuss("list"))[0].unread,125);
  const recent=(await discuss("view",{read:true})).posts;
  assert.equal(recent.length,100);
  assert.equal((await discuss("list"))[0].unread,25);
  const older=(await discuss("view",{post:recent[0].id})).posts;
  await discuss("view",{visible:older.map(p=>p.id)});
  assert.equal((await discuss("list"))[0].unread,0);
  await discuss("vote",{post:poll.id,choice:1});
  await discuss("vote",{post:poll.id,choice:2});
  assert.deepEqual((await discuss("view",{post:recent[0].id})).posts[0].votes,{"2":1});
  await assert.rejects(discuss("vote",{post:poll.id,choice:7}));
  await discuss("reply",{value:"private reply"});
  await assert.rejects(discuss("members",{members:[c]}));
  await assert.rejects(discuss("resolve",{value:"bad"}));
  await act(a);
  assert.equal((await discuss("list"))[0].unread,1);
  await discuss("resolve",{value:"private decision"});
  await assert.rejects(discuss("reply",{value:"closed"}));
  await discuss("publish",{value:"public summary"});
  await assert.rejects(discuss("publish",{value:"public summary"}));
  await act(c);
  const visible=(await call("page",{chat:groupId})).messages;
  assert.equal(visible.length,2);
  assert.ok(visible.some(m=>m.body.includes("public summary")));
  assert.equal(JSON.stringify(visible).includes("private"),false);
  assert.deepEqual(await call("search",{q:"private"}),[]);
  await act(a);
  await discuss("reopen");
  await discuss("members",{members:[c]});
  await act(b);
  await assert.rejects(discuss("view"));
  await act(a);
  await group("role",{user:b,enabled:true});
  await act(b);
  await group("edit",{title:"Edited",description:"Description"});
  await assert.rejects(group("remove",{user:a}));
  await assert.rejects(group("role",{user:c,enabled:true}));
  await assert.rejects(group("delete"));
  await group("remove",{user:c});
  await group("add",{members:[c]});
  await act(c);
  await assert.rejects(discuss("view"));
  await group("clear");
  assert.equal((await call("page",{chat:groupId})).messages.length,0);
  await act(a);
  assert.equal((await call("page",{chat:groupId})).messages.length,2);
  // Selected mentions resolve by member id, including a Unicode prefix and identical names.
  await db.exec(`reset role;update public.app_profiles set first_name='User1' where id='${c}'`);
  for(const user of [b,c]){
    await act(user);
    await call("alerts",{chat:groupId,value:"mentions"});
  }
  await act(a);
  const named={chat:groupId,value:"🐼 @User1 Panda вопрос",mentions:[{id:b,name:"User1 Panda",offset:2}],request:randomUUID()};
  const ping=await call("send",named);
  assert.equal((await call("send",named)).id,ping.id);
  const long=await call("send",{chat:groupId,value:"я".repeat(4000),request:randomUUID()});
  await act(b);
  const notice=(await call("unread")).chats.find(x=>x.id===groupId);
  assert.equal(notice.muted,false);
  assert.equal(notice.notify_id,ping.id);
  assert.equal((await call("index")).chats.find(x=>x.id===groupId).mention,true);
  await act(c);
  assert.equal((await call("unread")).chats.find(x=>x.id===groupId).muted,true);
  assert.equal((await call("index")).chats.find(x=>x.id===groupId).mention,false);
  await act(a);
  const dst={source:groupId,chat:direct,id:long.id,request:randomUUID()};
  const copy=await call("forward",dst);
  assert.equal((await call("forward",dst)).id,copy.id);
  const copies=(await call("page",{chat:direct})).messages.filter(m=>m.request_id===dst.request);
  assert.equal(copies.length,1);
  assert.equal(copies[0].body.length,4000);
  assert.equal(copies[0].forwarded,"User0 Panda");
  await assert.rejects(call("forward",{...dst,source:direct,request:randomUUID()}));
  const later={...named,request:randomUUID(),due:new Date(Date.now()+3600000).toISOString()};
  await call("schedule",later);
  await call("schedule",later);
  const tomorrow={...later,due:new Date(Date.now()+86400000).toISOString()};
  await call("reschedule",tomorrow);
  const pending=(await call("queue")).filter(x=>x.request===later.request);
  assert.equal(pending.length,1);
  assert.equal(Date.parse(pending[0].due),Date.parse(tomorrow.due));
  await act(b);
  await assert.rejects(call("unqueue",later));
  await act(a);
  await call("unqueue",later);
  await assert.rejects(call("reschedule",tomorrow));
  await discuss("members",{members:[c]});
  await assert.rejects(group("leave"));
  await group("leave",{user:b});
  await assert.rejects(discuss("view"));
  await act(c);
  assert.equal((await discuss("list"))[0].creator,c);
  await act(b);
  await group("transfer",{user:c});
  await assert.rejects(group("delete"));
  await group("hide",{chat:direct});
  assert.equal((await call("index")).chats.some(x=>x.id===direct),false);
  await act(a);
  await call("send",{chat:direct,value:"new message",request:randomUUID()});
  await act(b);
  assert.ok((await call("index")).chats.some(x=>x.id===direct));
  assert.equal((await call("page",{chat:direct})).messages.length,1);
  await act(c);
  await group("delete");
  await assert.rejects(discuss("view"));
  await assert.rejects(call("page",{chat:groupId}));
  await db.exec("reset role;set role anon");
  await assert.rejects(discuss("list"));
  await assert.rejects(group("clear"));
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
