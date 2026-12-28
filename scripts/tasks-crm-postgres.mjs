// Standalone, in-memory integration test; no connection to the application database.
// Install @electric-sql/pglite@0.3.14 in a temporary directory and set NODE_PATH to its node_modules.
import { createRequire } from "node:module";
const { PGlite } = createRequire(import.meta.url)("@electric-sql/pglite");
import fs from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite(),
  read = (n) => fs.readFileSync("supabase/migrations/" + n, "utf8").replaceAll("\r", "");
const ids = [1, 2, 3, 4].map((n) => "10000000-1111-1111-1111-11111111111" + n);
const [a, b, c, d] = ids;
const exec = async (s) => {
  try {
    return await db.exec(s);
  } catch (e) {
    console.error(
      e.message,
      e.detail,
      e.where,
      e.position,
      s.slice(Math.max(0, e.position - 90), Number(e.position) + 60),
    );
    process.exit(1);
  }
};
await exec(`create role anon;create role authenticated; create role service_role;
create schema auth;create schema storage;
create function auth.uid() returns uuid language sql as $$ select current_setting('test.actor')::uuid $$;
create table public.app_profiles(id uuid primary key,first_name text,last_name text);
create table public.app_user_access(user_id uuid primary key,system_role text,category_marketplace text,admin_level text,is_blocked boolean default false);
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
create table storage.objects(name text,bucket_id text);
create table public.app_notifications(recipient_id uuid,kind text,category text,title text,body text,href text,dedupe_key text,unique(recipient_id,dedupe_key));
${ids.map((x, i) => "insert into app_profiles values('" + x + "','Test','" + i + "');insert into app_user_access(user_id,system_role,admin_level) values('" + x + "','" + ["analyst", "procurement", "procurement", "ved"][i] + "','" + (i === 0 ? "admin" : "none") + "');").join("")}
${read("20261102_workspace_tasks_and_private_notes.sql").split("-- Explicitly")[0]}
${read("20261103024207_workspace_task_cancellation_realtime_notifications.sql").split("create index")[0]}
${read("20261110_workspace_admin_task_modes.sql").split("CREATE OR REPLACE FUNCTION public.workspace_tasks_snapshot_v2")[1].split("revoke all")[0].replace(/^/, "CREATE OR REPLACE FUNCTION public.workspace_tasks_snapshot_v2")};
${read("20261110_workspace_admin_task_modes.sql").split("CREATE OR REPLACE FUNCTION public.workspace_tasks_snapshot_v2")[0].replace(/^\$function\$$/gm,"$function$;")}
${read("20261111_shared_category_manager_task_access.sql")}
insert into workspace_tasks(title,created_by,urgency,created_department,target_department,comment)values('old','${a}','urgent','analyst','ved',E'Срок · 21.12.2026\\nПример');
`);
await exec(read("20261217044305_panda_tasks_crm.sql"));
await exec(read("20261228132000_completed_task_delete.sql"));
await exec(read("20261228143000_task_author_review.sql"));
let uid = a;
const rpc = async (op, data = {}, mode = "work") => {
  await db.exec("set role authenticated;set test.actor='" + uid + "'");
  return (await db.query("select public.workspace_tasks_crm($1,$2,$3) value", [mode, op, data])).rows[0]
    .value;
};
try {
  assert.ok((await rpc("snapshot")).tasks[0].due_at);
  let draft = {
    title: "test",
    urgency: "urgent",
    target_department: "procurement",
    assignee_id: b,
    helpers: [c],
    checklist: [{ title: "test", done: false }],
    due_at: "2026-12-17T10:00:00Z",
    repeat_days: 7,
  };
  const { id } = await rpc("create", draft);
  let current = async () => (await rpc("snapshot")).tasks.find((x) => x.id === id);
  const change = async (op, p = {}) => rpc(op, { id, version: (await current()).updated_at, ...p });
  await assert.rejects(change("delete_completed"),/постановщик/);
  await change("edit", { ...draft, description: "edit", remind_minutes: 60 });
  const file = id + "/" + a + "/test";
  await db.exec(
    "reset role;insert into storage.objects values('" + file + "','panda-task-files');set role authenticated",
  );
  const canFile = async (writing) =>
    (await db.query("select panda_tasks.can_file($1,$2) ok", [file, writing])).rows[0].ok;
  assert.equal(await canFile(true), true);
  assert.equal(await canFile(false), false);
  await rpc("file", { id, path: file, body: "test.txt" });
  assert.equal(await canFile(false), true);
  uid = d;
  await db.exec("set test.actor='" + uid + "'");
  assert.equal(await canFile(false), false);
  assert.equal(await canFile(true), false);
  assert.equal(await current(), undefined);
  await assert.rejects(rpc("activity", { id }));
  await assert.rejects(rpc("snapshot", {}, "admin"));
  uid = c;
  await assert.rejects(change("take"));
  await change("watch");
  uid = b;
  await assert.rejects(rpc("due", { id, version: (await current()).updated_at }));
  await assert.rejects(rpc("take", { id, version: "2020-01-01" }));
  await change("take");
  await assert.rejects(change("finish"),/на проверку/);
  await assert.rejects(db.query("select public.workspace_task_action_v2('work','finish',$1)",[{id}]),/на проверку/);
  await change("pause");
  assert.equal((await rpc("home")).tasks.find((x) => x.id === id).phase, "paused");
  await assert.rejects(change("finish"));
  await change("resume");
  await change("review");
  await assert.rejects(change("accept"));
  uid = a;
  await assert.rejects(change("return"));
  await change("return", { body: "redo" });
  uid = b;
  await assert.rejects(change("finish"),/на проверку/);
  await change("comment", { body: "@Test 2", mentions: [c] });
  await change("checklist", { checklist: [{ title: "test", done: true }] });
  await change("review");
  uid = a;
  await change("accept");
  assert.equal((await current()).status, "completed");
  const next = (await rpc("snapshot")).tasks.find((x) => x.previous_task === id);
  assert.equal(next.checklist[0].done, false);
  await rpc("reminders");
  await rpc("reminders");
  assert.ok((await rpc("activity", { id })).length > 7);
  const self = await rpc("create", { ...draft, target_department: "analyst", assignee_id: a, helpers: [],repeat_days:0 });
  const selfTask = async () => (await rpc("snapshot")).tasks.find(x=>x.id===self.id);
  await rpc("take",{id:self.id,version:(await selfTask()).updated_at});
  await rpc("finish",{id:self.id,version:(await selfTask()).updated_at});
  assert.equal((await selfTask()).status,"completed");
  const shared = await rpc("create", { ...draft, target_department: "admin", assignee_id: null, helpers: [],repeat_days:0 });
  assert.ok((await rpc("snapshot", {}, "admin")).tasks.length);
  await db.exec(`reset role; update app_user_access set admin_level='admin' where user_id='${b}'`);
  const adminStep = async op => {
    const task = (await rpc("snapshot", {}, "admin")).tasks.find(x=>x.id===shared.id);
    return rpc(op, {id:shared.id,version:task.updated_at}, "admin");
  };
  uid=b;
  await adminStep("take");
  await assert.rejects(adminStep("finish"),/на проверку/);
  uid=a;
  await assert.rejects(adminStep("finish"),/на проверку/);
  uid=b;
  await adminStep("review");
  uid=a;
  await adminStep("accept");
  await rpc("cancel", { id: next.id, version: next.updated_at });
  const cancelled=(await rpc("snapshot")).tasks.find(x=>x.id===next.id);
  await assert.rejects(rpc("delete_completed",{id:next.id,version:cancelled.updated_at}),/постановщик/);
  uid=b;
  await assert.rejects(change("delete_completed"),/постановщик/);
  uid=a;
  await assert.rejects(change("delete_completed",{version:null}),/изменилась/);
  await change("delete_completed");
  assert.equal(await current(),undefined);
  assert.ok((await rpc("snapshot")).tasks.some(x=>x.id===next.id));
  await assert.rejects(rpc("activity",{id}),/недоступна/);
  assert.equal(await canFile(false),false);
  uid=b;
  assert.equal(await current(),undefined);
  uid=a;
  // Exercise real task + discussion migrations together, including both directions of access.
  await exec(`reset role;
    alter table app_profiles add column avatar_path text;
    alter table storage.buckets add column allowed_mime_types text[];
    alter table storage.objects add column metadata jsonb;`);
  for (const file of fs.readdirSync("supabase/migrations").filter(x=>x.includes("messenger") && x.endsWith(".sql")).sort()) {
    await exec(read(file));
  }
  await exec(read("20261217100600_discussion_task_links.sql"));
  await rpc("snapshot");
  const groupId = "30000000-1111-1111-1111-111111111111";
  await db.query("select public.workspace_chat_create_everyday($1,'Team',$2)", [[b,c],groupId]);
  const source=(await db.query("select public.workspace_messenger_hub('send',$1) x",[
    {chat:groupId,value:"order",request:"30000000-1111-1111-1111-111111111112"}
  ])).rows[0].x.id;
  const topic=(await db.query("select public.workspace_discussions('create',$1) x",[
    {chat:groupId,members:[b],title:"restricted",source}
  ])).rows[0].x.id;
  const fromTopic={...draft,helpers:[],repeat_days:0,related_path:"/messenger?chat="+groupId+"&topic="+topic,related_label:"Обсуждение"};
  await assert.rejects(rpc("create",{...fromTopic,assignee_id:c}),/участников обсуждения/);
  const linked=await rpc("create",fromTopic);
  const statuses=async()=>(await db.query("select public.workspace_discussion_tasks($1) x",[topic])).rows[0].x;
  assert.equal((await statuses())[0].id,linked.id);
  uid=b;
  assert.equal((await rpc("snapshot")).tasks.find(t=>t.id===linked.id).related_path,fromTopic.related_path);
  assert.equal((await statuses())[0].status,"not_started");
  uid=c;
  await rpc("snapshot");
  assert.deepEqual(await statuses(),[]);
  await assert.rejects(rpc("create",fromTopic),/участников обсуждения/);
  console.log(
    "PASS migration, legacy dates, departmental visibility, assignment, review, comments, checklist, reminders, recurrence, admin mode and cancellation",
  );
} catch (e) {
  console.error(e.message, e.where, e.detail, e.stack?.slice(0, 350));
  process.exitCode = 1;
} finally {
  await db.close();
}
