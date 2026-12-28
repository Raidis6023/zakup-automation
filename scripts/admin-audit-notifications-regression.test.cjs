"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const get = file => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const migration = get("supabase/migrations/20261112_audit_notifications_v1.sql");
const logs = get("app/admin/logs/LogsClient.tsx");
const page = get("app/admin/logs/page.tsx");
const notifications = get("app/NoticeCenter.tsx");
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
assert.match(notifications,/act\("read",n\)/);
assert.match(header,/useInbox\(/);
assert.match(sidebar,/tab==="notifications"/);
assert.match(sync,/identity\(createAdminClient\(\),verified.claims.sub\)\).admin/);
assert.match(get("app/api/home/notifications/route.ts"),/eq\("recipient_id",user\)/);
assert.match(get("app/api/home/notifications/route.ts"),/eq\("requires_action",false\)/);
const ts=require("typescript"),{createStatus,STAGES}=require("../infra/scheduler/status.mjs");
const compiledSync=ts.transpileModule(get("lib/notifications/marketplaces.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
async function notificationWarningTest(){
 const now=Date.parse("2026-12-08T05:42:11Z");
 class Clock extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
 const report=createStatus("2026-12-08");report.checkedAt=new Clock().toISOString();
 for(const [,route] of STAGES)Object.assign(report.stages[route],{state:"complete",updatedAt:report.checkedAt});
 const mod={exports:{}};
 const deps=name=>name==="node:fs/promises"?{readFile:async()=>JSON.stringify(report)}:name==="@/lib/supabase/server"?{createClient:async()=>({auth:{getClaims:async()=>({data:{claims:{sub:"fixture"}}})}})}:name==="@/infra/scheduler/status.mjs"?require("../infra/scheduler/status.mjs"):require(name);
 new Function("require","module","exports","Date","process",compiledSync)(deps,mod,mod.exports,Clock,{env:{PANDA_SCHEDULER_STATUS_FILE:"fixture"}});
 const read=()=>mod.exports.marketCards();
 const clean=await read();
 report.stages["/api/agents/yandex-finance-campaigns-cron"].warning={reports:1,report_day:"2026-12-07"};
 report.stages["/api/agents/ozon-finance-ads"].warning={reports:1,kind:"OZON_ADVERTISING_PARTIAL"};
 report.stages["/api/agents/ozon-finance-ads"].detail="Фоновая история Ozon";
 report.stages["/api/agents/wb-finance-ads-cron"].warning={reports:28,kind:"WB_ADVERTISING_PARTIAL"};
 report.stages["/api/agents/wb-finance-ads-cron"].detail="Фоновая сверка: предупреждение";
 const warned=await read();
 for(const [i,card] of warned.entries()){
  assert.equal(clean[i].kind,"success");
  assert.equal(card.id,clean[i].id);assert.notEqual(card.revision,clean[i].revision);
  assert.equal(card.kind,"partial");assert.equal(card.severity,"warning");
 }
 report.stages["/api/wb/daily-sync"].state="waiting";
 assert.equal((await read()).find(n=>n.marketplace==="wildberries").kind,"attention");
 report.stages["/api/wb/daily-sync"].state="failed";
 const fail=(await read()).find(x=>x.marketplace==="wildberries");
 assert.equal(fail.kind,"failure");assert.equal(fail.severity,"critical");
 console.log("PASS notifications: warnings and complete stages share identity, not state; real failures remain visible");
}
notificationWarningTest().catch(error=>{console.error(error);process.exitCode=1;});

function loadTS(file,imports={}){
 const source=ts.transpileModule(get(file),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const out={};
 new Function("require","exports",source)(id=>imports[id]??require(id),out);
 return out;
}
const model=loadTS("lib/notifications/model.ts");
const policy=loadTS("lib/workspace/policy.ts",{"../../app/ui/workspace-breadcrumb-routes":{canonicalWorkspacePath:p=>p}});
const deps={"@/lib/workspace/policy":policy,"./model":model,"@/lib/supabase/admin":{}};
const access=loadTS("lib/notifications/access.ts",deps);
const server=loadTS("lib/notifications/server.ts",{...deps,"./access":access});
const {issues}=loadTS("lib/notifications/publish.ts",{...deps,"./server":server,"./access":access});
const role=(r,admin=false)=>policy.scopeFor({system_role:r,category_marketplace:"ozon",is_blocked:false,admin_level:admin?"admin":"none"});
for(const r in policy.roles){
 for(const k of ["progress","success","partial","attention","failure"]){
  assert.equal(access.eligible(role(r),k),false);
  assert.equal(access.eligible(role(r,true),k),true);
 }
 assert.equal(server.visible({kind:"sync_failure",category:"sync",href:"/admin/logs"},role(r)),false);
 assert.equal(access.eligible(role(r),"profit","ozon"),["analyst","manager"].includes(r));
}
assert.equal(access.eligible(role("category_manager"),"enot","ozon"),true);
assert.equal(access.eligible(role("category_manager"),"enot","wildberries"),false);
assert.equal(access.eligible({...role("ved"),permissions:{registry:0}},"cost","ozon"),false);
assert.equal(access.eligible({...role("procurement"),permissions:{sku:0}},"mayak","ozon"),false);
assert.ok(access.eligible(role("procurement"),"mayak","ozon"));
assert.ok(access.eligible(role("ved"),"cost","ozon"));
const p=server.validate({...model.defaults,scheduled:true,days:[1],zone:"UTC",start:"22:00",end:"06:00",rules:{review:{panel:false},direct:{panel:true}}});
assert.equal(model.quiet(p,false,new Date("2026-12-29T05:59Z")),false);
assert.equal(model.quiet(p,false,new Date("2026-12-29T06:00Z")),true);
assert.equal(model.quiet({...p,pause:"always",critical:true},true),false);
assert.ok(model.selected(p,"review","panel"));
assert.ok(!model.selected(p,"direct","panel"));
assert.throws(()=>server.validate({...p,zone:"placeholder"}));
assert.throws(()=>server.validate({...p,days:[7]}));
assert.ok(server.validDevice("https://fcm.googleapis.com/fcm/send/subscription"));
assert.ok(!server.validDevice("http://localhost:3000"));
assert.ok(!server.validDevice("https://fcm.googleapis.com.invalid/"));
const gaps=issues([{article:"a",result:null,master_code:"x",dataGaps:["Нет себестоимости на 20.12"]},{article:"b",missing_rates:["ТК Маяк"]},{offer_id:"c",estimated_result:0,master_code:"y",data_gaps:[]}]);
assert.deepEqual([...gaps.profit],["a"]);assert.deepEqual([...gaps.enot],["b"]);assert.deepEqual([...gaps.cost],["a"]);assert.deepEqual([...gaps.mayak],["b"]);
console.log("PASS six roles, new and legacy sync, current permissions, overnight schedule, required events, devices and finance gaps");
