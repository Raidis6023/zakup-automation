"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),ts=require("typescript");
const {NextRequest}=require("next/server");
const {STAGES,createStatus,reportDay}=require("../infra/scheduler/status.mjs");
const {shiftDay}=require("../app/admin/scheduler/model.mjs");
const root=path.resolve(__dirname,"..");

// Execute the real route handlers with an isolated journal and a transactional
// in-memory stand-in for the existing audit table. No network or real secrets.
function fixture(iso="2026-12-03T07:18:00Z") {
  let now=Date.parse(iso);
  class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  const f={rows:[],inserts:[],auth:200,failRead:false,failInsert:false,throwRead:false,nextId:1,reads:0};
  f.report=createStatus(reportDay(new Clock()));
  f.report.checkedAt=new Clock().toISOString();
  f.report.control={protocol:1,paused:false,lastCommandId:null,lastCommandAction:null,lastCommandAppliedAt:null,checkedAt:new Clock().toISOString(),available:true};
  const value=(row,key)=>key.startsWith("details->>")?row.details?.[key.slice(10)]:row[key];
  class Query {
    constructor(){this.filters=[];this.sorts=[];this.count=Infinity;this.kind="read";this.single=false;}
    select(){return this;}
    eq(key,v){this.filters.push(row=>String(value(row,key))===String(v));return this;}
    gte(key,v){this.filters.push(row=>String(value(row,key))>=String(v));return this;}
    in(key,values){this.filters.push(row=>values.includes(value(row,key)));return this;}
    order(key,{ascending=true}={}){this.sorts.push({key,ascending});return this;}
    limit(count){this.count=count;return this;}
    abortSignal(){return this;}
    maybeSingle(){this.single=true;return this;}
    insert(rows){this.kind="insert";this.values=Array.isArray(rows)?rows:[rows];return this;}
    update(fields){this.kind="update";this.fields=fields;return this;}
    async execute(){
      f.reads++;
      if(this.kind==="insert"){
        if(f.failInsert)return {data:null,error:{message:"database unavailable"}};
        const rows=this.values.map(row=>({...structuredClone(row),id:String(f.nextId++),created_at:new Clock().toISOString()}));
        f.rows.push(...rows);f.inserts.push(rows);return {data:rows,error:null};
      }
      if(f.throwRead)throw Error("database unavailable");
      if(f.failRead)return {data:null,error:{message:"database unavailable"}};
      let rows=f.rows.filter(row=>this.filters.every(filter=>filter(row)));
      for(const {key,ascending} of [...this.sorts].reverse())rows.sort((a,b)=>{
        const left=key==="id"?BigInt(a[key]):a[key],right=key==="id"?BigInt(b[key]):b[key];
        return (left<right?-1:left>right?1:0)*(ascending?1:-1);
      });
      rows=rows.slice(0,this.count);
      if(this.kind==="update")for(const row of rows)Object.assign(row,this.fields);
      return {data:this.single?(rows[0]??null):rows,error:null};
    }
    then(resolve,reject){return this.execute().then(resolve,reject);}
  }
  const cache=new Map();
  function load(file){
    if(cache.has(file))return cache.get(file).exports;
    const moduleValue={exports:{}};cache.set(file,moduleValue);
    const source=ts.transpileModule(fs.readFileSync(path.join(root,file),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const resolve=name=>{
      if(name==="server-only")return {};
      if(name==="node:fs/promises")return {readFile:async()=>{
        if(f.report===null)throw Object.assign(Error("missing journal"),{code:"ENOENT"});
        return JSON.stringify(f.report);
      }};
      if(name==="@/lib/supabase/admin")return {createAdminClient:()=>({from:()=>new Query()})};
      if(name==="@/lib/supabase/server")return {createClient:async()=>({
        auth:{getUser:async()=>({data:{user:f.auth===401?null:{id:"admin-user"}},error:null})},
        rpc:async()=>({data:{has_admin_access:f.auth===200},error:null})
      })};
      if(name==="@/lib/server/system-diagnostics")return {recordFacts:async()=>{},recover:async()=>{}};
      if(name==="./coverage")return {readSchedulerCoverage:async()=>[]};
      if(name.startsWith("@/"))return name.endsWith(".mjs")?require(path.join(root,name.slice(2))):load(name.slice(2)+".ts");
      return require(name);
    };
    new Function("require","module","exports","Date",source)(resolve,moduleValue,moduleValue.exports,Clock);
    return moduleValue.exports;
  }
  f.admin=load("app/api/admin/scheduler/route.ts");
  f.internal=load("app/api/internal/scheduler-diagnostics/route.ts");
  f.target=()=>shiftDay(reportDay(new Clock()),-1);
  f.command=(action,extra={},headers={})=>f.admin.POST(new NextRequest("https://panda.example/api/admin/scheduler",{
    method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify({action,targetDay:f.target(),...extra})
  }));
  f.get=()=>f.admin.GET(new NextRequest("https://panda.example/api/admin/scheduler"));
  f.internalGet=()=>f.internal.GET(new NextRequest("http://panda-web:3000/api/internal/scheduler-diagnostics",{headers:{authorization:"Bearer "+process.env.CRON_SECRET}}));
  f.ack=(id,command,authorized=true)=>f.internal.POST(new NextRequest("http://panda-web:3000/api/internal/scheduler-diagnostics",{
    method:"POST",headers:{"content-type":"application/json",authorization:authorized?"Bearer "+process.env.CRON_SECRET:"Bearer wrong"},body:JSON.stringify({action:"ack_control",id,command})
  }));
  f.claim=(id,route,targetDay=f.target())=>f.internal.POST(new NextRequest("http://panda-web:3000/api/internal/scheduler-diagnostics",{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+process.env.CRON_SECRET},body:JSON.stringify({action:"claim_retry",id,route,targetDay})
  }));
  f.load=load;
  f.advance=ms=>{now+=ms;};
  return f;
}
process.env.CRON_SECRET="test-only-scheduler-control-secret-not-production";

test("command routes enforce session, admin role, JSON and same-site writes",async()=>{
  for(const auth of [401,403]){
    const f=fixture();f.auth=auth;
    assert.equal((await f.get()).status,auth);
    assert.equal((await f.command("pause")).status,auth);
    assert.equal(f.reads,0);
  }
  const f=fixture();
  assert.equal((await f.command("pause",{}, {"sec-fetch-site":"cross-site"})).status,403);
  assert.equal((await f.command("pause",{}, {"content-type":"text/plain"})).status,415);
  assert.equal((await f.command("start_container")).status,400);
  assert.equal((await f.command("start_stage",{route:"https://attacker.example"})).status,400);
  assert.equal(f.rows.length,0);
});

test("pause is durable desired state; runner ACK is authorized, bound and idempotent",async()=>{
  const f=fixture();
  const response=await f.command("pause");assert.equal(response.status,200);
  const result=await response.json();assert.ok(result.controlCommandId);
  assert.equal(f.report.control.paused,false,"saving a request must not claim it was applied");
  assert.equal(f.rows.length,1);assert.equal(f.rows[0].actor_id,"admin-user");
  let snapshot=await (await f.get()).json();
  assert.equal(snapshot.pendingControl.action,"pause");assert.equal(snapshot.paused,false);
  const protocol=await (await f.internalGet()).json();
  assert.equal(protocol.controlProtocol,1);assert.equal(protocol.control.action,"pause");
  assert.equal((await f.ack(result.controlCommandId,"pause",false)).status,401);
  assert.equal((await f.ack(result.controlCommandId,"resume")).status,409);
  assert.equal(f.rows[0].result,"pending");
  assert.equal((await f.ack(result.controlCommandId,"pause")).status,200);
  assert.equal((await f.ack(result.controlCommandId,"pause")).status,200);
  assert.equal((await (await f.internalGet()).json()).control.action,"pause","acknowledgement must retain desired pause");
  f.report.control={...f.report.control,paused:true,lastCommandId:result.controlCommandId,lastCommandAction:"pause",lastCommandAppliedAt:f.report.checkedAt};
  snapshot=await (await f.get()).json();assert.equal(snapshot.pendingControl,null);assert.equal(snapshot.paused,true);
  assert.equal((await f.command("resume")).status,200);
  assert.equal((await (await f.internalGet()).json()).control.action,"resume");
});

test("start_all atomically queues canonical unfinished stages and resumes; repeats deduplicate",async()=>{
  const f=fixture();f.report.control.paused=true;
  f.report.stages[STAGES[0][1]].state="complete";
  const first=await (await f.command("start_all")).json();
  assert.equal(first.queued,12);assert.equal(f.inserts.length,1);
  assert.equal(f.inserts[0].length,13);
  assert.equal(f.inserts[0].filter(row=>row.action==="scheduler_control_requested").length,1);
  assert.ok(f.rows.filter(row=>row.action==="sync_retry_requested").every(row=>row.details.target_day===f.target()));
  const second=await (await f.command("start_all")).json();
  assert.equal(second.queued,0);assert.equal(second.already,12);
  assert.equal(second.controlCommandId,first.controlCommandId);assert.equal(f.inserts.length,1);
  const protocol=await (await f.internalGet()).json();assert.equal(protocol.requests.length,12);
  assert.equal(protocol.control.action,"start_all");
});

test("market, stage and retry select only their stages and never resume a paused queue",async()=>{
  const f=fixture();f.report.control.paused=true;
  const failed=STAGES.find(row=>row[0]==="yandex_market")[1];f.report.stages[failed].state="failed";
  const response=await f.command("start_market",{marketplace:"wildberries"});assert.equal(response.status,200);
  assert.equal((await response.json()).queued,5);
  assert.ok(f.rows.every(row=>row.action==="sync_retry_requested"));
  assert.ok(f.rows.every(row=>STAGES.some(([market,route])=>market==="wildberries"&&route===row.object_id)));
  assert.equal((await (await f.command("retry_failed")).json()).queued,1);
  assert.equal((await (await f.command("retry",{route:failed})).json()).queued,0);
  assert.equal((await f.command("start_stage",{route:STAGES[0][1]})).status,200);
  assert.equal(f.report.control.paused,true);assert.ok(f.rows.every(row=>row.action==="sync_retry_requested"));
});

test("claim binds a queued request to its exact route and current cycle",async()=>{
  const f=fixture(),route=STAGES[0][1];
  assert.equal((await f.command("start_stage",{route})).status,200);
  const id=f.rows[0].id;
  assert.equal((await f.claim(id,route,"2026-12-01")).status,400);
  assert.equal((await f.claim(id,STAGES[1][1])).status,409);
  assert.equal(f.rows[0].result,"pending");
  assert.equal((await f.claim(id,route)).status,200);
  assert.equal((await f.claim(id,route)).status,409);
  assert.equal(f.report.stages[route].state,"pending","acceptance does not invent an execution result");
  assert.deepEqual((await (await f.internalGet()).json()).requests,[]);
});

test("morning requests are accepted before recovery; closed-cycle requests are explicit",async()=>{
  const morning=fixture("2026-12-02T22:00:00Z");
  const s=await (await morning.get()).json();assert.equal(s.queueWindowOpen,false);assert.equal(s.queueAccepting,true);
  assert.equal((await morning.command("start_market",{marketplace:"wildberries"})).status,200);
  const late=fixture("2026-12-03T16:50:00Z");
  assert.equal((await late.command("start_stage",{route:STAGES[0][1]})).status,409);
  assert.equal((await late.command("pause")).status,200);
  late.report.control.paused=true;
  assert.equal((await late.command("start_all")).status,200,"resume works outside the stage acceptance window");
});

test("old protocol, stale journal and changed target cannot start work; pause does not clear safety",async()=>{
  for(const modify of [f=>{f.report=null;},f=>{delete f.report.control;},f=>{f.report.checkedAt="2026-12-03T06:00:00Z";}]){
    const f=fixture();modify(f);assert.equal((await f.command("start_all")).status,409);assert.equal(f.rows.length,0);
  }
  const f=fixture();
  assert.equal((await f.command("start_all",{targetDay:"2026-12-01"})).status,409);
  f.report.blocked=true;
  assert.equal((await f.command("start_all")).status,409);
  assert.equal((await f.command("pause")).status,200);
  assert.equal((await f.command("resume")).status,200);assert.equal(f.report.blocked,true);
  f.report.blocked=false;f.report.quarantined=["ozon"];
  assert.equal((await f.command("start_market",{marketplace:"ozon"})).status,409);
  assert.equal((await f.command("start_market",{marketplace:"wildberries"})).status,200);
});

test("channel freshness is independent of heartbeat; durable pause remains possible during outage",async()=>{
  const f=fixture();f.report.control.checkedAt="2026-12-03T07:16:00Z";
  const s=await (await f.get()).json();assert.equal(s.online,true);assert.equal(s.control.available,false);
  assert.equal(s.capabilities.pause,true);assert.equal((await f.command("pause")).status,200);
});

test("database read and atomic insert failures cannot report a saved start",async()=>{
  for(const key of ["failRead","throwRead","failInsert"]){
    const f=fixture();f[key]=true;
    assert.equal((await f.command("start_all")).status,503,key);assert.equal(f.rows.length,0,key);
  }
  const f=fixture();f.failRead=true;assert.equal((await f.internalGet()).status,503);
});

test("a delayed lower command ID cannot displace the newest desired state",async()=>{
  const f=fixture();
  f.rows.push({id:"9007199254740993",module:"system",action:"scheduler_control_requested",object_id:"scheduler",result:"success",created_at:"2026-12-03T07:00:00Z",details:{command:"pause"}});
  f.rows.push({id:"9007199254740992",module:"system",action:"scheduler_control_requested",object_id:"scheduler",result:"pending",created_at:"2026-12-03T07:17:00Z",details:{command:"resume"}});
  const s=await (await f.internalGet()).json();assert.equal(s.control.id,"9007199254740993");assert.equal(s.control.action,"pause");
  f.report.control.lastCommandId="9007199254740993";
  assert.equal((await (await f.get()).json()).pendingControl,null);
});

test("v8 commands and receipt reconciliation isolate only the matching lane",async()=>{
 const f=fixture(),ads="/api/agents/wb-finance-ads-cron",core="/api/wb/daily-sync";
 f.report.engineVersion=8;f.report.quarantined=["wildberries"];f.report.quarantinedLanes=["wildberries_ads"];f.report.isolatedRoutes=[ads];
 const s=await (await f.get()).json();
 assert.equal(s.engineVersion,8);assert.equal(s.groups.find(g=>g.id==="wildberries").isolated,false);
 assert.equal(s.groups.flatMap(g=>g.stages).find(x=>x.route===ads).canQueue,false);
 assert.equal((await f.command("start_stage",{route:ads})).status,409);
 assert.equal((await f.command("start_stage",{route:core})).status,200);
 const key="2026-12-03T07:10",target=f.target();
 const request=new NextRequest("http://panda-web:3000"+ads,{headers:{authorization:"Bearer "+process.env.CRON_SECRET,"X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":ads,"X-Panda-Scheduler-Attempt":key}});
 const {withSchedulerV8Receipt}=f.load("lib/server/scheduler-v8-receipt.ts");
 const result=await withSchedulerV8Receipt(ads,request,()=>Promise.resolve(Response.json({ok:false,diagnostic_code:"RATE_LIMIT",retryAt:"2026-12-03T08:18:00Z"},{status:429})));
 assert.equal(result.status,429);
 const reconcile=(extra={})=>f.internal.POST(new NextRequest("http://panda-web:3000/api/internal/scheduler-diagnostics",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_SECRET,"content-type":"application/json"},body:JSON.stringify({action:"reconcile_lane",route:ads,attemptKey:key,targetDay:target,...extra})}));
 assert.equal((await (await reconcile()).json()).verified,true);
 assert.equal((await (await reconcile()).json()).state,"waiting");
 assert.equal((await (await reconcile({route:core})).json()).verified,false);
 assert.equal((await reconcile({targetDay:"2026-12-01"})).status,400);
 assert.equal((await (await reconcile({attemptKey:"2026-12-03T07:11"})).json()).verified,false);
 const receipt=f.rows.find(row=>row.action==="sync_terminal_receipt");assert.ok(receipt);
 f.rows.push({...structuredClone(receipt),id:"99999"});
 assert.equal((await (await reconcile()).json()).verified,false,"ambiguous receipts must not release a lane");
});


test("WB warning and background receipt retain typed evidence and distinguish actual daily invalidation",async()=>{
 const f=fixture(),ads="/api/agents/wb-finance-ads-cron",target=f.target();
 const request=(key,background=false)=>new NextRequest("http://panda-web:3000"+ads,{headers:{authorization:"Bearer "+process.env.CRON_SECRET,"X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":ads,"X-Panda-Scheduler-Attempt":key,...(background?{"X-Panda-Scheduler-Background":"1"}:{})}});
 const {withSchedulerV8Receipt}=f.load("lib/server/scheduler-v8-receipt.ts");
 const warning={kind:"WB_ADVERTISING_PARTIAL",report_day:target,daily_coverage:"billing_verified",billed_campaigns:11,billed_confirmed:11,pending_campaigns:364};
 const body={ok:true,coverage_complete:false,wb_daily_accepted:true,wb_daily_confirmation:{day:target,state:"billing_verified"},warning_reports:28,report_warning:warning};
 await withSchedulerV8Receipt(ads,request("2026-12-03T07:10"),()=>Promise.resolve(Response.json(body)));
 const first=f.rows.find(r=>r.action==="sync_terminal_receipt");assert.equal(first.details.state,"complete");assert.equal(first.details.warning.kind,"WB_ADVERTISING_PARTIAL");
 await withSchedulerV8Receipt(ads,request("2026-12-03T07:11",true),()=>Promise.resolve(Response.json({ok:true,wb_daily_confirmation:{day:target,state:"incomplete"},advertising:{ok:true,status:"waiting"}})));
 const reconcile=async key=>(await (await f.internal.POST(new NextRequest("http://panda-web:3000/api/internal/scheduler-diagnostics",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_SECRET,"content-type":"application/json"},body:JSON.stringify({action:"reconcile_lane",route:ads,attemptKey:key,targetDay:target})}))).json());
 const saved=await reconcile("2026-12-03T07:10");assert.equal(saved.verified,true);assert.equal(saved.warning.kind,"WB_ADVERTISING_PARTIAL");
 const bg=await reconcile("2026-12-03T07:11");assert.equal(bg.verified,true);assert.equal(bg.background,true);assert.equal(bg.daily_invalidated,true);assert.equal(bg.state,"waiting");
});


test("Ozon operational warning survives exact receipt reconciliation with historical deadline and auth invalidation",async()=>{
 const f=fixture(),ads="/api/agents/ozon-finance-ads",target=f.target();
 const request=(key,bg=false)=>new NextRequest("http://panda-web:3000"+ads,{headers:{authorization:"Bearer "+process.env.CRON_SECRET,"X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":ads,"X-Panda-Scheduler-Attempt":key,...(bg?{"X-Panda-Scheduler-Background":"1"}:{})}});
 const {withSchedulerV8Receipt}=f.load("lib/server/scheduler-v8-receipt.ts");
 const warning={kind:"OZON_ADVERTISING_PARTIAL",daily_coverage:"cpc_verified",report_day:target,cpc_rows:83,campaigns_total:50,campaigns_confirmed:17,campaigns_pending:33,campaigns_failed:4,progress_day:target};
 const body={ok:true,scheduler_v2:true,daily_sku:{ok:true},coverage_complete:false,history_missing_days:1,ozon_daily_accepted:true,ozon_daily_confirmation:{day:target,state:"verified",rows_saved:83},warning_reports:1,report_warning:warning,retry_scope:"history",retryAt:"2026-12-03T08:18:00Z"};
 await withSchedulerV8Receipt(ads,request("2026-12-03T07:10"),()=>Promise.resolve(Response.json(body)));
 const first=f.rows.find(r=>r.action==="sync_terminal_receipt");assert.equal(first.details.state,"complete");assert.equal(first.details.warning.kind,"OZON_ADVERTISING_PARTIAL");assert.equal(first.details.retry_scope,"history");
 await withSchedulerV8Receipt(ads,request("2026-12-03T07:11",true),()=>Promise.resolve(Response.json({...body,ok:false,ozon_daily_accepted:false,diagnostic_code:"AUTH",provider_http_status:401},{status:502})));
 const reconcile=async key=>(await (await f.internal.POST(new NextRequest("http://panda-web:3000/api/internal/scheduler-diagnostics",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_SECRET,"content-type":"application/json"},body:JSON.stringify({action:"reconcile_lane",route:ads,attemptKey:key,targetDay:target})}))).json());
 const saved=await reconcile("2026-12-03T07:10");assert.equal(saved.verified,true);assert.equal(saved.warning.kind,"OZON_ADVERTISING_PARTIAL");assert.equal(saved.retry_scope,"history");
 const bg=await reconcile("2026-12-03T07:11");assert.equal(bg.verified,true);assert.equal(bg.background,true);assert.equal(bg.daily_invalidated,true);assert.equal(bg.state,"failed");
});
