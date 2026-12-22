"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {PGlite}=require("@electric-sql/pglite");
const fs=require("node:fs"),ts=require("typescript");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,file);
const {catalog}=require("../lib/usage/catalog");
const {report,range,dayAt,shift}=require("../lib/usage/report");
const {parseBatch}=require("../lib/usage/protocol");
const {routeTool}=require("../lib/usage/routes");
const filters={role:"",entry:"",mode:"",market:"",section:"",state:""};
const uid="aabbbbcc-0000-4000-a000-111111111111";
const op="aabbbbcc-0000-4000-a000-222222222222";
const row={id:"sku.search",op,at:new Date().toISOString(),stage:"result",action:"search",entry:"menu",market:""};
test("No free text, business confirmations, user fields, chat history or oversize batches",()=>{
  assert.ok(parseBatch([row],false));
  for(const extra of [{text:"no"},{query:"no"},{actor:uid},{role:"manager"},{id:"task.manage",action:"create"},
    {id:"chat.action",stage:"visit",action:"page"},{entry:"/url"},{id:"admin.scheduler",action:"diagnose"},
    {op:"anything"},{duration:-1},{reason:"stack trace"},{id:"proc.handoff",action:"submit"}])
    assert.equal(parseBatch([{...row,...extra}],false),null);
  assert.equal(parseBatch(Array(25).fill(row),false),null);
  assert.equal(routeTool("/heatmap/1").market,"ozon");
  assert.deepEqual(routeTool("/heatmap/2"),routeTool("/wildberries/heatmap"));
  assert.equal(routeTool("/ved-orders/"+op).id,"ved.order");
  assert.equal(routeTool("/ved/orders/"+op).id,"ved.order");
  for (const [path, id] of Object.entries({
    orders:"ved.accept","commercial-offers":"ved.offer",registry:"ved.registry",
    "registry/calculator":"ved.cost",documents:"ved.docs",references:"ved.reference",
  })) {
    assert.equal(routeTool("/ved/"+path).id,id);
    assert.deepEqual(routeTool("/"+path),routeTool("/ved/"+path));
  }
  assert.equal(routeTool("/messenger"),null);
  assert.equal(dayAt(Date.parse("2026-12-10T17:00:00Z")),"2026-12-11");
  assert.equal(range("2026-02-30","2026-03-01"),null);
  assert.equal(new Set(catalog.map(t=>t.id)).size,catalog.length);
});
test("Private pilot schema, no data before start, idempotence, protected admin reads and reconciliation",async()=>{
  const db=new PGlite();
  try{
  await db.exec(`
    set time zone 'Asia/Krasnoyarsk';
    create role anon;create role authenticated;create role service_role; create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '${uid}'::uuid $$;
    create table app_user_access(user_id uuid primary key,system_role text,admin_level text,is_blocked bool);
    insert into app_user_access values('${uid}','manager','admin',false),('${op}','analyst',null,false);
    create table workspace_tasks(id uuid,created_by uuid,created_department text,target_department text,status text,cancelled_at timestamptz);
    create table china_calculation_runs(id uuid,actor_id uuid,calculated_at timestamptz);
    create table china_calculation_items(calculation_run_id uuid,container_final_units int,truck_final_units int);
    create table ved_orders(id uuid,created_by_user_id uuid,created_at timestamptz,calculation_run_id uuid,preparation_department text,china_plan_vehicle text);
    create table ved_order_audit_log(ved_order_id uuid,actor_user_id uuid,event_type text,created_at timestamptz);
    create table app_audit_events(created_at timestamptz,actor_id uuid,details jsonb,module text);
  `);
  const sql=fs.readFileSync("supabase/migrations/20261218123000_panda_tool_usage.sql","utf8");
  await db.exec(sql);
  await db.exec(sql);
  const one=async(q,args=[])=>(await db.query(q,args)).rows[0].x;
  const write=async(e)=>one("select panda_usage_write($1,$2,'v1') x",[uid,JSON.stringify(e)]);
  const read=(user=uid)=>one("select panda_usage_read($1,current_date-2, current_date) x",[user]);
  assert.equal(await write([row]),false);
  await assert.rejects(read(op));
  await db.exec("set role authenticated");
  await assert.rejects(read());
  await assert.rejects(db.query("select * from panda_usage.events"));
  await db.exec("reset role");
  await db.query("select panda_usage_control($1,'start',$2,'v1')",[uid,JSON.stringify(catalog)]);
  const e={...row,at:new Date(Date.now()+1000).toISOString()};
  await write([e,e]);await write([e]);
  await db.exec(`
    set request.headers='{"x-client-info":"panda-home"}';
    insert into workspace_tasks values('${op}','${uid}','manager','procurement','new',null);
    set request.headers='{"x-client-info":"panda-tasks"}';
    update workspace_tasks set status='in_progress';
    insert into china_calculation_runs values('${op}','${uid}',now()),(gen_random_uuid(),null,now());
    insert into china_calculation_items values('${op}',10,0);
    insert into ved_orders values('${uid}','${uid}',now(),'${op}','procurement',null),('${op}','${uid}',now(),null,'procurement',null);
    insert into ved_order_audit_log values('${op}','${uid}','order_sent_to_ved',now()),('${op}','${uid}','ved_order_taken_in_work',now());
    insert into app_audit_events select now(),'${uid}','{"requested_via":"scheduler_panel","command":"start_all"}','system' from generate_series(1,4);
    select panda_usage_jobs(jsonb_build_array(jsonb_build_object('day',current_date,'at',now(),'step',1,'market','ozon','state','running','attempts',1)));
    select panda_usage_jobs(jsonb_build_array(jsonb_build_object('day',current_date,'at',now(),'step',1,'market','ozon','state','complete','attempts',3)));
  `);
  await read();
  const data=await read();
  assert.deepEqual(data.gaps,[]);
  assert.equal(data.events.length,9);
  assert.equal(data.events.find(e=>e.feature==="task.manage"&&e.action==="create").entry,"home");
  assert.equal(data.events.find(e=>e.feature==="task.manage"&&e.action==="take").entry,"tasks");
  assert.equal(data.jobs.length,1);assert.equal(data.jobs[0].attempts,3);
  assert.equal(Number(await one("select sum(n) x from panda_usage.daily")),9);
  assert.equal(data.events.find(e=>e.feature==="proc.demand").reason,"needed");
  assert.equal(data.events.find(e=>e.feature==="proc.draft"&&e.entry==="manual").parent,null);
  assert.equal(data.events.find(e=>e.feature==="proc.handoff").flow,data.events.find(e=>e.feature==="ved.accept").flow);
  assert(!JSON.stringify(data).includes(uid));
  assert(!JSON.stringify(data).includes(op));
  await db.query("select panda_usage_control($1,'stop','[]','v1')",[uid]);
  assert.equal(await write([e]),false);
  } finally {await db.close();}
});
test("New workspace routes have a catalog code or explicitly stay private",()=>{
  const root=require("node:path").join(__dirname,"../app");
  for(const path of fs.readdirSync(root,{recursive:true})){
    const name=path.replaceAll("\\","/");
    if(!name.endsWith("/page.tsx")&&name!=="page.tsx")continue;
    const url="/"+name.replace(/\/?page\.tsx$/,"").replaceAll("[id]","object");
    if(["/login","/set-password","/messenger"].includes(url))continue;
    if(["/sandbox/[[...section]]","/admin/versions","/admin/roles"].includes(url)){
      assert.equal(routeTool(url),null);
      continue;
    }
    const tool=routeTool(url);
    assert.ok(tool&&catalog.find(t=>t.id===tool.id),url);
  }
});
test("Sandbox visits are excluded from employee activity",()=>{
  for (const path of ["/sandbox","/sandbox/ved/documents","/sandbox/ozon/sales","/sandbox/manager"])
    assert.equal(routeTool(path),null);
});
test("Audience, 30-day baseline, retries, timeouts, privacy, inactive collectors and linked orders",()=>{
  const today="2026-12-18",now=Date.parse(today+"T02:00:00Z"),p=range(shift(today,-29),today,now);
  const access=Array.from({length:60},(_,i)=>({day:shift(today,-i),admin:true,role:"manager",actor:uid}));
  const events=[];
  let seq=0;
  const add=(feature,stage,props={})=>{
    const day=props.day||shift(today,-1);
    events.push({feature,stage,day,actor:uid,role:"manager",mode:"work",entry:"manual",market:"",
      reason:"",duration:null,action:"read",operation:"op"+(++seq),ts:Date.parse(day+"T02:00:00Z"),n:1,...props});
  };
  add("task.manage","visit");
  add("admin.scheduler","visit",{entry:"scheduler",mode:"admin"});
  add("admin.scheduler","visit",{entry:"submenu",mode:"admin"});
  for(const [op,stage] of [["1","error"],["2","result"]]){
    add("mp.heatmap","start",{operation:op,market:"ozon"});
    add("mp.heatmap",stage,{operation:op,market:"ozon",reason:op==="2"?"retry":"network",duration:850});
  }
  add("mp.heatmap","start",{operation:"3",market:"ozon"});
  add("mp.heatmap","start",{operation:"4",day:today,market:"ozon",ts:now-3000});
  for(let i=0;i<12;i++)add("proc.demand",i<2?"error":"result",
    {day:shift(today,-10),reason:i>=6?"needed":"no_need",flow:"calculation"+i});
  for(const i of [6,7,7,8])add("proc.draft","result",{parent:"calculation"+i,day:shift(today,-9)});
  add("proc.draft","result",{flow:"manual",day:shift(today,-9)});
  add("proc.handoff","result",{flow:"manual",day:shift(today,-8)});
  add("ved.accept","result",{flow:"manual",day:shift(today,-7)});
  for(let i=0;i<35;i++)add("sku.search","result",{day:shift(today,-i)});
  const data={access,events,verified:true,enabled:true,last:new Date(now).toISOString(),start:shift(today,-60),gaps:[],jobs:[{day:today,market:"ozon",state:"complete",attempts:3}]};
  const payload=report(data,p,filters,now);
  const find=id=>payload.rows.find(r=>r.id===id);
  assert.equal(find("task.manage").views,1);
  assert.equal(find("task.manage").attempts,0);
  assert.equal(find("admin.scheduler").visitors,1);
  assert.equal(find("admin.scheduler").detail.sources.length,2);
  assert.equal(find("admin.scheduler").attempts,0);
  assert.equal(payload.scheduled.attempts,3);
  assert.equal(payload.scheduled.runs,1);
  assert.equal(find("sku.search").people,1);
  assert.equal(find("sku.search").previous,5);
  assert.equal(find("mp.heatmap").results,1);
  assert.equal(find("mp.heatmap").failures,1);
  assert.equal(find("mp.heatmap").detail.retries,1);
  assert.deepEqual(find("mp.heatmap").detail.completion,{expired:3,finished:1,pending:1,unknown:1});
  assert.equal(find("proc.demand").attempts,12);
  assert.equal(find("proc.demand").results,10);
  assert.deepEqual(find("proc.demand").detail.conversion,{next:"proc.draft",done:3,eligible:6,waiting:0});
  assert.equal(find("proc.handoff").detail.conversion.done,1);
  assert.equal(find("mp.cover_test").results,null);
  assert.equal(find("mp.finance").results,null);
  assert(!JSON.stringify(payload).includes(uid));
  assert(!JSON.stringify(payload).includes("calculation7"));
  assert.equal(report(data,p,{...filters,role:"manager"},now).rows.find(t=>t.id==="sku.search").detail,null);
  assert.equal(report({...data,enabled:false},p,filters,now).rows.find(t=>t.id==="sku.search").results,null);
  assert.equal(report({...data,access:access.slice(2)},p,filters,now).coverage,"gap");
});

test("Section demand separates views from commands, visitors from visits, and absence from missing evidence",()=>{
  const today="2026-12-18", now=Date.parse(today+"T06:00:00Z");
  const p=range(shift(today,-29),today,now);
  const actors=["employee-1","employee-2","employee-3","employee-4"];
  const access=Array.from({length:60},(_,i)=>actors.map(actor=>({
    actor,day:shift(today,-i),role:"manager",admin:true,
  }))).flat();
  const events=[];
  function add(feature,day,actor,stage="visit",extra={}) {
    events.push({feature,actor,day,role:"manager",mode:"work",entry:"menu",market:"",
      action:stage==="visit"?"page":"command",stage,n:1,...extra});
  }
  for (const day of [today,p.until]) for(const actor of actors){
    add("mp.sales",day,actor,"visit",{market:"ozon",n:2});
    for (const id of ["mp.heatmap","mp.finance","ozon.fbo","mp.cover_test","mp.repricer_interest"])
      add(id,day,actor,"exposure",{market:"ozon"});
    for (const id of ["proc.draft","ved.docs","admin.overview","manager.summary","proc.reference"])
      add(id,day,actor,"exposure");
  }
  add("mp.sales",p.from,actors[0],"visit",{market:"ozon"});
  add("mp.sales",today,actors[0],"visit",{market:"wildberries"});
  add("admin.scheduler",today,actors[0],"visit",{mode:"admin",action:"command"});
  add("manager.summary",p.until,actors[0]);
  add("mp.heatmap",today,actors[0],"result",{market:"yandex_market",action:"read"});
  const data={access,events,enabled:true,verified:true,start:p.previous,last:new Date(now).toISOString(),jobs:[],gaps:[]};
  const get=(changes={},flags={},period=p)=>report({...data,...changes},period,{...filters,...flags},now).sections;
  const sections=get();
  const find=(id,market="")=>sections.find(r=>r.id===id&&r.market===market);
  const ozon=find("mp.sales","ozon");
  assert.equal(ozon.visitors,4);
  assert.equal(ozon.views,9);
  assert.equal(ozon.days,2);
  assert.equal(ozon.previous,4);
  assert.equal(ozon.popular,true);
  assert.equal(find("mp.sales","wildberries").visitors,1);
  assert.equal(find("admin.scheduler").views,0);
  assert.equal(find("admin.scheduler").unused,false);
  assert.equal(find("mp.heatmap","ozon").review,true);
  assert.equal(find("mp.heatmap","yandex_market").unused,false);
  assert.equal(find("manager.summary").unused,true);
  assert.equal(find("manager.summary").review,false);
  assert.equal(find("proc.draft").review,false);
  assert.equal(find("mp.finance","ozon").review,false);
  assert.equal(find("ozon.fbo","ozon").review,false);
  assert.equal(find("ved.docs").unused,false);
  assert.equal(find("ved.offer").unused,false);
  assert.equal(sections.some(r=>r.id.startsWith("chat.")||r.id==="mp.cover_test"||r.id==="sku.search"),false);
  assert(!JSON.stringify(sections).includes("employee-"));
  assert.equal(get({enabled:false}).every(r=>r.visitors===null&&!r.unused&&!r.review&&!r.popular),true);
  for (const changes of [{verified:false},{access:access.slice(8)},{events:[]},{start:today}])
    assert(!get(changes).some(r=>r.unused||r.review||r.popular));
  assert(!get({gaps:["mp.heatmap"]}).some(r=>r.id==="mp.heatmap"&&r.review));
  assert(!get({}, {}, range(shift(today,-6),today,now)).some(r=>r.review));
  const wb=get({}, {market:"wildberries"});
  assert(wb.length&&wb.every(r=>r.market==="wildberries"&&!r.review));
  assert.equal(wb.find(r=>r.id==="mp.sales").visitors,null);
  assert(!get({},{mode:"admin"}).some(r=>r.market));
});

const {parseReset,scopes,matchesReset}=require("../lib/usage/reset");
const {appearanceCounts}=require("../lib/usage/appearance");
const {journal}=require("../lib/usage/journal");
const {usageDirectory}=require("../lib/usage/directory");
test("Web journal uses the persistent cache at runtime and respects operator settings",()=>{
  const web=Object.freeze({NODE_ENV:"production",PANDA_RELEASE_SHA:"f66d189"});
  assert.equal(usageDirectory(web),"/app/.next/cache/panda-usage");
  assert.equal(usageDirectory({...web,PANDA_USAGE_DIRECTORY:"/data/custom"}),"/data/custom");
  assert.equal(usageDirectory({...web,PANDA_USAGE_DIRECTORY:""}),null);
  assert.equal(usageDirectory({NODE_ENV:"production"}),null);
  assert.equal(usageDirectory({...web,NODE_ENV:"development"}),null);
});
test("Reset scopes follow menu pages, market and Krasnoyarsk calendar boundaries",()=>{
  const now=Date.parse("2026-12-21T05:32:00Z");
  for(const [period,days] of [["24h",1],["7d",7],["28d",28]]){
    const reset=parseReset({scope:"all",period},now);
    assert.equal(reset.from,now-days*86400000);
    assert.equal(reset.until,now);
  }
  assert.equal(new Set(scopes.map(s=>s.key)).size,scopes.length);
  for(const scope of scopes)for(const id of scope.ids)assert.ok(catalog.some(t=>t.id===id),id);
  for(const scope of ["","bad","__proto__"])assert.equal(parseReset({scope,period:"7d"},now),null);
  for(const from of ["2026-02-29","2026-12-22","2026-12-19"])assert.equal(parseReset({
    period:"custom",scope:"all",from,to:"2026-12-18"},now),null);
  const r=parseReset({scope:"ozon/financier",period:"custom",from:"2026-12-19",to:"2026-12-19"},now);
  assert.equal(new Date(r.from).toISOString(),"2026-12-18T17:00:00.000Z");
  assert.equal(r.until-r.from,86400000-1);
  const e={feature:"mp.finance",market:"ozon",action:"page",ts:r.from};
  assert.ok(matchesReset(r,e));
  for(const change of [{market:"wildberries"},{feature:"mp.sales"},{ts:r.from-1},{ts:r.until+1}])
    assert.equal(matchesReset(r,{...e,...change}),false);
});
test("Appearance counts the latest allowed value per person and never accepts free text",()=>{
  const pref={...row,id:"settings.appearance",action:"palette.ocean"};
  assert.ok(parseBatch([pref],false));
  assert.ok(parseBatch([{...pref,action:"wallpaper.01"}],false));
  for(const action of ["wallpaper.02","palette.other","__proto__","text"])assert.equal(parseBatch([{...pref,action}],false),null);
  const e={...pref,actor:"a",feature:pref.id,ts:10};
  const events=[e,{...e,action:"palette.plum-rose",ts:1},{...e,actor:"b"},{...e,action:"wallpaper.01"}];
  assert.deepEqual(appearanceCounts(events,false),{palettes:[["palette.ocean",2]],wallpapers:[["wallpaper.01",1]]});
  assert.deepEqual(appearanceCounts(events,true),{palettes:[],wallpapers:[]});
});
test("Persistent journal stays off by default, deduplicates, erases actual records and ignores retries",async t=>{
  const volume=fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"panda-usage-"));
  const dir=require("node:path").join(volume,"panda-usage");
  t.after(()=>fs.rmSync(volume,{recursive:true,force:true}));
  const j=journal(dir);
  const save=rows=>j.record(uid,"manager",true,rows);
  assert.equal(await j.status(),null);
  assert.equal(await save([row]),false);
  assert.equal(fs.existsSync(dir),false);
  assert.equal(await j.control("start",[{user_id:uid,system_role:"manager",admin_level:"admin"}]),true);
  assert.equal(await journal(dir).status(),true);
  if(process.platform!=="win32")assert.equal(fs.statSync(dir).mode&0o777,0o700);
  const at=new Date().toISOString(),today=dayAt();
  const read=()=>journal(dir).snapshot(shift(today,-1),today);
  const a={...row,at,id:"mp.finance",stage:"visit",action:"page",market:"ozon"};
  const b={...a,op:uid,market:"wildberries"};
  const c={...row,at,id:"settings.appearance",action:"wallpaper.01"};
  await Promise.all([save([a,b]),save([a,c])]);
  const steps=[{at,day:today,step:1,market:"ozon",attempts:1,state:"complete"}];
  await j.sample(steps);
  assert.equal((await read()).events.length,3);
  assert.equal(await j.control("verify"),true);
  assert.equal(await j.reset(parseReset({scope:"ozon/financier",period:"24h"})),1);
  await save([a]);
  assert.deepEqual((await read()).events.map(e=>e.market),["wildberries",""]);
  assert.equal(await j.reset(parseReset({scope:"wallpaper",period:"7d"})),1);
  assert.equal((await read()).jobs.length,1);
  assert.equal(await j.reset(parseReset({scope:"all",period:"28d"})),2);
  await j.sample(steps);
  await save([a,b,c]);
  assert.equal((await read()).jobs.length,0);
  assert.equal((await read()).events.length,0);
  assert.equal(await j.status(),true);
  assert.equal(await j.control("stop"),true);
  assert.equal(await save([c]),false);
  const raw=fs.readdirSync(dir).map(f=>fs.readFileSync(require("node:path").join(dir,f),"utf8")).join("");
  assert(!raw.includes(uid)&&!raw.includes(op)&&!raw.includes("wallpaper.01"));
});
