"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const get = file => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const migration = get("supabase/migrations/20261112_audit_notifications_v1.sql");
const logs = get("app/admin/logs/LogsClient.tsx");
const page = get("app/admin/logs/page.tsx");
const notifications = get("app/SyncNotificationsClient.ts");
const header = get("app/HomeHeaderActions.tsx");
const sidebar = get("app/HomeRightPanel.tsx");
const sync = get("app/api/home/sync-notifications/route.ts");

for (const table of ["app_audit_events", "app_notifications"]) {
  assert.ok(migration.includes("create table if not exists public." + table), table);
  assert.ok(migration.includes("alter table public." + table + " enable row level security"), table + ": RLS");
  assert.ok(migration.includes("revoke all on public." + table + " from public, anon, authenticated"), table + ": protected");
}
for (const action of ["app_audit_feed", "app_notifications_snapshot", "app_notification_action"]) {
  assert.ok(migration.includes("function public." + action + "("), action);
}
assert.ok(migration.includes("v_admin_level not in ('admin','senior_admin')"), "Only admins may query history");
assert.ok(migration.includes("where id=p_id and recipient_id=auth.uid()"), "Notification state must be own-only");
assert.ok(migration.includes("unique(recipient_id,dedupe_key)"), "No duplicate user notifications");
assert.ok(migration.includes("app-personal-notes-v1"), "Reminders need a scheduled producer");
assert.ok(migration.includes("app_track_task"), "New task events need audit");
assert.ok(migration.includes("app_track_sync"), "Sync failures need audit");
assert.ok(migration.includes("app_track_user_access"), "Role changes need audit");
assert.ok(!migration.includes("n.title,'/tasks'"), "Private note titles must not enter notifications");
assert.ok(page.includes("<LogsClient />"), "Logs page must render real feed");
assert.ok(logs.includes('rpc("app_audit_feed"'), "Log data must be server filtered");
assert.ok(logs.includes("PAGE_SIZE = 40"), "Logs must be paginated");
assert.ok(logs.includes("Asia/Krasnoyarsk"), "Log timestamps use workspace timezone");
assert.ok(logs.includes("Данные и расчёты"), "Historical business log group present");
assert.ok(notifications.includes('rpc("app_notifications_snapshot"'), "The header/panel share server inbox");
assert.ok(notifications.includes('rpc("app_notification_action"'), "Server backs read and dismissal");
assert.ok(notifications.includes('id: "server:" + row.id'), "Source scoped notification IDs");
assert.ok(header.includes("markSyncNotificationRead(notification.id)"), "Bell must mark opened notices");
assert.ok(sidebar.includes("markSyncNotificationRead(notification.id)"), "Sidebar must mark opened notices");
assert.ok(header.includes("notification.unread !== false"), "Bell counts unread server notifications");
assert.ok(!sync.includes("test-stock-zero:"), "Fake stock notifications removed");
console.log("PASS Admin audit and notifications: RLS, log feed, dedup, reminders, shared inbox and no fake alerts");


// Real notification handler: completed-with-warning and clean completed
// are deliberately identical in title, description, revision and severity.
const ts=require("typescript"),{createStatus,STAGES}=require("../infra/scheduler/status.mjs");
const compiledSync=ts.transpileModule(sync,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
async function notificationWarningTest(){
 const now=Date.parse("2026-12-08T05:42:11Z");
 class Clock extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
 const report=createStatus("2026-12-08");report.checkedAt=new Clock().toISOString();
 for(const [,route] of STAGES)Object.assign(report.stages[route],{state:"complete",updatedAt:report.checkedAt});
 const mod={exports:{}};
 const deps=name=>name==="node:fs/promises"?{readFile:async()=>JSON.stringify(report)}:name==="@/lib/supabase/server"?{createClient:async()=>({auth:{getClaims:async()=>({data:{claims:{sub:"fixture"}}})}})}:name==="@/infra/scheduler/status.mjs"?require("../infra/scheduler/status.mjs"):require(name);
 new Function("require","module","exports","Date","process",compiledSync)(deps,mod,mod.exports,Clock,{env:{PANDA_SCHEDULER_STATUS_FILE:"fixture"}});
 const read=async()=>{const r=await mod.exports.GET();assert.equal(r.status,200);return (await r.json()).notifications;};
 const clean=await read();
 report.stages["/api/agents/yandex-finance-campaigns-cron"].warning={reports:1,report_day:"2026-12-07"};
 report.stages["/api/agents/ozon-finance-ads"].warning={reports:1,kind:"OZON_ADVERTISING_PARTIAL"};
 report.stages["/api/agents/ozon-finance-ads"].detail="Фоновая история Ozon";
 report.stages["/api/agents/wb-finance-ads-cron"].warning={reports:28,kind:"WB_ADVERTISING_PARTIAL"};
 report.stages["/api/agents/wb-finance-ads-cron"].detail="Фоновая сверка: предупреждение";
 const warned=await read();
 assert.deepEqual(warned,clean);
 for(const card of warned){assert.equal(card.kind,"sync_success");assert.equal(card.severity,"info");assert.ok(!/предупрежд/i.test(card.title+" "+card.description));}
 report.stages["/api/wb/daily-sync"].state="failed";
 const fail=(await read()).find(x=>x.marketplace==="wildberries");
 assert.equal(fail.kind,"sync_failure");assert.equal(fail.severity,"critical");
 console.log("PASS notifications: warnings on completed stages have identical green cards; real failures remain visible");
}
notificationWarningTest().catch(error=>{console.error(error);process.exitCode=1;});
