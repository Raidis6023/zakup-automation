const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { NextRequest } = require("next/server");

// Exercise the real HTTP handlers with local stand-ins for the finance DB and
// the shared advertising worker. No tokens or marketplace requests are used.
function fixture(route, options={}) {
  const calls = [], tables=[];
  const db = options.db??{
    from(table) {
      tables.push(table);
      if (table === "work_role_access") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
          data: { admin_level: "none", system_role:"category_manager", category_marketplace:"wildberries", is_blocked: false },
        }) }) }) };
      }
      const q={select:()=>q,gte:()=>q,lte:()=>q,gt:()=>q,then:(resolve,reject)=>Promise.resolve({data:[]}).then(resolve,reject)};return q;
    },
  };
  function stub(name) {
    if (name.endsWith("/workspace/policy")) return {scopeFor: row=>row,finance:(row,mp,write)=>row.system_role==="category_manager"&&row.category_marketplace==="wildberries"&&mp==="wb"&&write};
    if (name.endsWith("/wb-finance-aux-sync/route")) {
      return { async runAuxiliarySync(scope, scheduled = false) {
        calls.push({ scope, scheduled });
        return scope==="orders"?{ok:true,orders:{ok:true,complete:true,rows:42}}:scope==="storage"?{ok:true,storage:{ok:true,status:"generating",retryAt:"2099-01-01T00:00:00Z"}}:options.adsResult??{ ok: true };
      } };
    }
    if (name.endsWith("/scheduler-v8-receipt")) return {withSchedulerV8Receipt:async(_route,_req,work)=>work()};
    if (name.endsWith("/supabase/admin")) return { createAdminClient: () => db };
    if (name.endsWith("/supabase/server")) return { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: "operator" } } }) },
    }) };
    // Stop the unrelated financial download before it can contact WB.
    if (name.endsWith("/integrations/secrets")) return { getIntegrationSecret: async () => options.token??null };
    if (name.endsWith("/november-finance-recovery")) return {financeDays:(from,to)=>Array.from({length:Math.max(0,Math.round((Date.parse(to)-Date.parse(from))/86400000)+1)},(_,i)=>new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10)),recoveryStart:"2026-11-01",recoveryEnd:"2026-12-02"};
    if (name.endsWith("/operation-guard")) return {exclusiveOperation:async(_,fn)=>fn()};
    if (name.endsWith("/finance-cursor.mjs")) return require("../lib/wb/finance-cursor.mjs");
    if (name.endsWith("/advertising-recovery.mjs")) return require("../lib/wb/advertising-recovery.mjs");
    return require(name);
  }
  const filename = path.resolve(__dirname, "../app/api/agents", route, "route.ts");
  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const moduleValue = { exports: {} };
  new Function("require", "module", "exports", "process", "Date", "fetch", source)(
    stub, moduleValue, moduleValue.exports, { env: { CRON_SECRET: "local-fixture" } }, options.Date??Date, options.fetch??fetch,
  );
  const request = (method, headers) => new NextRequest("http://localhost/api/agents/" + route, { method, headers });
  return { handlers: moduleValue.exports, calls, request, tables };
}

for (const [route, scope] of [["wb-finance-cron", "all"], ["wb-finance-ads-cron", "ads"]]) {
  test(route + " enables scheduled retries only for an authenticated scheduler attempt", async () => {
    const f = fixture(route);
    const attempt = { "X-Panda-Scheduler-Attempt": "2026-12-04T03:37" };
    const auth = { authorization: "Bearer local-fixture" };
    assert.equal((await f.handlers.GET(f.request("GET", attempt))).status, 401);
    assert.equal(f.calls.length, 0);
    await f.handlers.GET(f.request("GET", auth));
    await f.handlers.GET(f.request("GET", { ...auth, ...attempt }));
    assert.deepEqual(f.calls, [{ scope, scheduled: false }, { scope:scope==="all"?"core":scope, scheduled: true }]);
  });
}

test("manual WB finance POST keeps the usual advertising worker even with a scheduler header", async () => {
  const f = fixture("wb-finance-cron");
  await f.handlers.POST(f.request("POST", { "X-Panda-Scheduler-Attempt": "2026-12-04T03:37" }));
  assert.deepEqual(f.calls, [{ scope: "all", scheduled: false }]);
});


test("scheduled core finance never reads advertising coverage",async()=>{
 const f=fixture("wb-finance-cron");
 await f.handlers.GET(f.request("GET",{authorization:"Bearer local-fixture","X-Panda-Scheduler-Attempt":"2026-12-04T03:37"}));
 assert.ok(f.tables.includes("wb_finance_daily_snapshots"));
 assert.ok(!f.tables.includes("wb_finance_ad_snapshots"));
});


test("v8 WB core runs only selected component; a missing finance token does not call auxiliary workers",async()=>{
 const f=fixture("wb-finance-cron");
 const headers={authorization:"Bearer local-fixture","X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":"/api/agents/wb-finance-cron","X-Panda-Scheduler-Attempt":"2026-12-07T07:45"};
 const run=(component,completed="")=>f.handlers.GET(f.request("GET",{...headers,"X-Panda-Scheduler-Component":component,"X-Panda-Scheduler-Completed":completed}));
 const failure=await run("finance"),fin=await failure.json();
 assert.equal(failure.status,503);assert.equal(fin.performed_component,"finance");
 assert.equal(fin.results.finance.diagnostic_code,"AUTH");
 assert.equal(f.calls.length,0);
 const orders=await (await run("orders")).json();
 assert.equal(orders.results.orders.complete,true);assert.equal(orders.results.finance.complete,false);
 const storage=await (await run("storage","orders")).json();
 assert.equal(storage.results.orders.complete,true);assert.equal(storage.results.storage.complete,false);
 assert.equal(storage.retryAt,"2099-01-01T00:00:00Z");
 assert.deepEqual(f.calls,[{scope:"orders",scheduled:true},{scope:"storage",scheduled:true}]);
 assert.ok(!f.tables.includes("wb_finance_ad_snapshots"));
});


// Reproduce audit:671: an older completed job has no V1 checkpoint and
// published snapshots are sourced from earlier run days. The production
// loader must inspect actual coverage instead of looping on legacy_unverified.
const auditNow=Date.parse("2026-12-07T08:48:23Z");
class AuditDate extends Date {
 constructor(...args){super(...(args.length?args:[auditNow]));}
 static now(){return auditNow;}
}
const legacyDays=Array.from({length:31},(_,i)=>new Date(Date.parse("2026-11-06")+i*86400000).toISOString().slice(0,10));
const legacyJob={run_day:"2026-12-07",date_from:legacyDays[0],date_to:legacyDays.at(-1),status:"complete",last_error:null,rows_saved:62,next_offset:62,updated_at:"2026-12-07T01:00:00Z",retry_at:null};
function legacyFixture({missing=[],zero=[],wrongCount=[],wrongSource=[],early=[],readError=false,resetError=false,race=false,current=false}={}){
 const job={...legacyJob},operations=[],snapshots=legacyDays.filter(d=>!missing.includes(d)).map(d=>({snapshot_day:d,source_run_day:"2026-12-06",line_count:zero.includes(d)?0:2,captured_at:early.includes(d)?d+"T00:00:00Z":"2026-12-07T01:00:00Z"}));
 if(current){
  job.last_error="PANDA_WB_RRD_V1:"+JSON.stringify({v:1,from:job.date_to,to:job.date_to,period:"daily",phase:"publish",listOffset:0,reports:[],cursor:"0",seen:{},sums:{},days:{},pages:0});
  job.date_from=job.date_to; snapshots.find(s=>s.snapshot_day===job.date_to).source_run_day=job.run_day;
 }
 const db={
  from(table){
   let action="select",value=null,head=false,filters={};
   const q={
    select(_fields,opts){head=opts?.head===true;return q;},
    eq(k,v){filters[k]=v;return q;},gte(k,v){filters["gte:"+k]=v;return q;},lte(k,v){filters["lte:"+k]=v;return q;},gt(k,v){filters["gt:"+k]=v;return q;},
    abortSignal(){return q;},update(v){action="update";value=v;return q;},
    maybeSingle:async()=>table==="wb_finance_cache_jobs"?{data:job,error:null}:assert.fail("Unexpected single: "+table),
    then(resolve,reject){
     const result=(()=>{
      operations.push({table,action,filters:{...filters},value});
      if(action==="update"){
       assert.equal(table,"wb_finance_cache_jobs");
       assert.equal(filters.run_day,job.run_day);assert.equal(filters.status,"complete");assert.equal(filters.updated_at,job.updated_at);
       if(resetError)return {error:{message:"database unavailable"}};
       if(race)return {data:[],error:null};
       Object.assign(job,value);return {data:[{run_day:job.run_day}],error:null};
      }
      if(table==="wb_finance_daily_snapshots")return {data:snapshots.filter(s=>(!filters["gte:snapshot_day"]||s.snapshot_day>=filters["gte:snapshot_day"])&&(!filters["lte:snapshot_day"]||s.snapshot_day<=filters["lte:snapshot_day"])&&(!filters["gte:source_run_day"]||s.source_run_day>=filters["gte:source_run_day"])),error:null};
      if(table==="wb_finance_daily_lines"&&head){
       if(readError)return {count:null,error:{message:"count unavailable"}};
       const day=filters.snapshot_day,source=filters.source_run_day;
       return {count:wrongCount.includes(day)?1:wrongSource.includes(day)&&source?1:2,error:null};
      }
      assert.fail("Unexpected query: "+table+" "+action);
     })();
     return Promise.resolve(result).then(resolve,reject);
    }
   };return q;
  },
  rpc(){assert.fail("Legacy recovery must not republish a source");}
 };
 const f=fixture("wb-finance-cron",{db,token:"fixture",Date:AuditDate,fetch:async()=>assert.fail("No network request during legacy inspection")});
 const headers={authorization:"Bearer local-fixture","X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":"/api/agents/wb-finance-cron","X-Panda-Scheduler-Attempt":"2026-12-07T08:48","X-Panda-Scheduler-Component":"finance","X-Panda-Scheduler-Completed":"orders,storage"};
 return {job,operations,run:async()=>{const r=await f.handlers.GET(f.request("GET",headers));return {http:r.status,value:(await r.json()).results.finance};}};
}
test("legacy WB complete source with consistent published days is reused regardless of older source run_day",async()=>{
 const f=legacyFixture(),{http,value}=await f.run();
 assert.equal(http,200);assert.equal(value.complete,true);assert.equal(value.verified_coverage,true);assert.equal(value.legacy_reused,true);assert.equal(value.rowsSaved,62);
 assert.equal(f.operations.filter(x=>x.table==="wb_finance_daily_lines").length,62);
 assert.ok(f.operations.every(x=>x.action==="select"));
});
test("legacy WB missing, zero, mismatched source and premature snapshots reopen the job without publishing",async()=>{
 const missing=legacyDays[3],zero=legacyDays[8],wrongCount=legacyDays[13],wrongSource=legacyDays[19],early=legacyDays[30];
 const f=legacyFixture({missing:[missing],zero:[zero],wrongCount:[wrongCount],wrongSource:[wrongSource],early:[early]});
 const {http,value}=await f.run();
 assert.equal(http,200);assert.equal(value.complete,false);assert.equal(value.status,"recovery_scheduled");
 assert.equal(value.diagnostic_step,"finance_legacy_recovery");assert.deepEqual(value.missing_report_days,[missing,zero,wrongCount,wrongSource,early]);
 assert.equal(f.job.status,"waiting");assert.equal(f.job.date_from,early);assert.equal(f.job.date_to,early);assert.equal(f.job.rows_saved,0);
 const cp=JSON.parse(f.job.last_error.slice("PANDA_WB_RRD_V1:".length));
 assert.equal(cp.cursor,"0");assert.equal(cp.phase,"list");assert.equal(cp.from,early);assert.equal(cp.to,legacyDays.at(-1));
 assert.equal(f.operations.filter(x=>x.action!=="select").length,1);assert.equal(f.operations.at(-1).table,"wb_finance_cache_jobs");
});
test("unknown DB coverage and failed recovery CAS remain diagnostic failures; no published mutation",async()=>{
 for(const option of [{readError:true},{missing:[legacyDays[0]],resetError:true}]){
  const f=legacyFixture(option),{http,value}=await f.run();
  assert.equal(http,503);assert.equal(value.diagnostic_code,"DATABASE");assert.equal(value.complete,false);
  assert.equal(f.job.status,"complete");assert.ok(f.operations.every(x=>x.action==="select"||x.table==="wb_finance_cache_jobs"));
 }
});
test("another process winning the recovery compare-and-set is waiting, not a second overwrite",async()=>{
 const f=legacyFixture({missing:[legacyDays[0]],race:true}),{http,value}=await f.run();
 assert.equal(http,200);assert.equal(value.diagnostic_code,"BUSY");assert.equal(value.complete,false);assert.equal(f.job.status,"complete");
});
test("current-format completed narrow window also recovers a missing older day",async()=>{
 const f=legacyFixture({current:true,missing:[legacyDays[1]]}),{http,value}=await f.run();
 assert.equal(http,200);assert.equal(value.status,"recovery_scheduled");assert.equal(f.job.date_from,legacyDays[1]);assert.equal(f.job.date_to,legacyDays[1]);assert.equal(f.job.status,"waiting");
});


test("legacy WB job resumes list/detail and publishes only after provider reconciliation; no replay after verification",async()=>{
 let time=auditNow;
 class Clock extends Date {constructor(...args){super(...(args.length?args:[time]));}static now(){return time;}}
 const target=legacyDays.at(-1),job={...legacyJob},operations=[],calls=[];
 const snapshots=new Map(legacyDays.slice(0,-1).map(d=>[d,{snapshot_day:d,source_run_day:"2026-12-06",line_count:2,captured_at:"2026-12-07T01:00:00Z"}]));
 // An old unpublished staging tail must not count towards the replacement.
 const stage=new Map([[0,{run_day:job.run_day,line_index:0,payload:{old:true}}],[1,{run_day:job.run_day,line_index:1,payload:{old:true}}]]);
 let slot=null,published=false;
 const reportId="900719925474099312",rowId="900719925474099311";
 const db={
  from(table){
   let action="select",value=null,head=false,filters={};
   const q={
    select(_fields,opts){head=opts?.head===true;return q;},
    eq(k,v){filters[k]=v;return q;},gte(k,v){filters["gte:"+k]=v;return q;},lte(k,v){filters["lte:"+k]=v;return q;},gt(k,v){filters["gt:"+k]=v;return q;},
    abortSignal(){return q;},update(v){action="update";value=v;return q;},upsert(v){action="upsert";value=v;return q;},delete(){action="delete";return q;},
    async maybeSingle(){if(table==="wb_finance_cache_jobs")return {data:{...job},error:null};if(table==="wb_sync_state")return {data:slot,error:null};assert.fail("Unexpected single: "+table);},
    then(resolve,reject){
     const result=(()=>{
      operations.push({table,action});
      if(table==="wb_finance_cache_jobs"&&action==="update"){
       assert.equal(filters.run_day,job.run_day);
       if(filters.status!==undefined&&filters.status!==job.status||filters.updated_at!==undefined&&filters.updated_at!==job.updated_at)return {data:[],error:null};
       Object.assign(job,value);return {data:[{run_day:job.run_day}],error:null};
      }
      if(table==="wb_sync_state"&&action==="upsert"){slot={...slot,...value};return {error:null};}
      if(table==="wb_finance_cache_lines"&&action==="upsert"){for(const row of value)stage.set(row.line_index,row);return {error:null};}
      if(table==="wb_finance_cache_lines"&&action==="delete"){for(const key of stage.keys())if(key>=filters["gte:line_index"])stage.delete(key);return {error:null};}
      if(table==="wb_finance_daily_snapshots"&&action==="select")return {data:[...snapshots.values()].filter(s=>(!filters["gte:snapshot_day"]||s.snapshot_day>=filters["gte:snapshot_day"])&&(!filters["lte:snapshot_day"]||s.snapshot_day<=filters["lte:snapshot_day"])&&(!filters["gte:source_run_day"]||s.source_run_day>=filters["gte:source_run_day"])),error:null};
      if(table==="wb_finance_daily_lines"&&head){const snap=snapshots.get(filters.snapshot_day);return {count:snap&&(!filters.source_run_day||snap.source_run_day===filters.source_run_day)?snap.line_count:0,error:null};}
      assert.fail("Unexpected query: "+table+" "+action);
     })();
     return Promise.resolve(result).then(resolve,reject);
    }
   };return q;
  },
  async rpc(name,args){
   assert.equal(name,"finance_publish_wb_daily");assert.equal(args.p_run_day,job.run_day);
   assert.equal(calls.length,4);assert.equal(job.status,"complete");assert.equal(stage.size,1);assert.equal(job.rows_saved,1);
   assert.equal(stage.get(0).payload.rrdId,rowId);
   assert.equal(published,false);
   published=true;snapshots.set(target,{snapshot_day:target,source_run_day:job.run_day,line_count:1,captured_at:new Clock().toISOString()});
   return {data:1,error:null};
  }
 };
 const responses=[
  new Response(JSON.stringify([{reportId,dateFrom:target,dateTo:target,currency:"RUB",reportType:1,forPaySum:"80.30",deliveryServiceSum:"2.10"}]),{status:200}),
  new Response(null,{status:204}),
  new Response(JSON.stringify([{rrdId:rowId,reportId,rrDate:target,currency:"RUB",docTypeName:"Продажа",forPay:"80.30",deliveryService:"2.10"}]),{status:200}),
  new Response(null,{status:204})
 ];
 const f=fixture("wb-finance-cron",{db,token:"fixture",Date:Clock,fetch:async(url,options)=>{
  const call=calls.length;calls.push({url,body:options.body});assert.ok(call<4);
  assert.ok(url.endsWith(call<2?"/sales-reports/list":"/sales-reports/detailed"));
  if(call===0)assert.equal(JSON.parse(options.body).offset,0);
  if(call===1)assert.equal(JSON.parse(options.body).offset,1);
  if(call===2)assert.equal(JSON.parse(options.body).rrdId,0);
  if(call===3)assert.match(options.body,new RegExp('"rrdId":'+rowId+'}'));
  assert.equal(published,false);return responses[call];
 }});
 const headers={authorization:"Bearer local-fixture","X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":"/api/agents/wb-finance-cron","X-Panda-Scheduler-Attempt":"2026-12-07T08:48","X-Panda-Scheduler-Component":"finance","X-Panda-Scheduler-Completed":"orders,storage"};
 const run=async()=>{const r=await f.handlers.GET(f.request("GET",headers));assert.equal(r.status,200);return (await r.json()).results.finance;};
 let v=await run();assert.equal(v.status,"recovery_scheduled");assert.equal(v.complete,false);assert.equal(calls.length,0);assert.equal(stage.size,2);
 for(let i=0;i<4;i++){time+=120000;v=await run();assert.equal(v.complete,false);assert.equal(calls.length,i+1);assert.equal(published,false);}
 time+=120000;v=await run();assert.equal(v.status,"published");assert.equal(v.complete,false);assert.equal(published,true);
 time+=120000;v=await run();assert.equal(v.complete,true);assert.equal(v.verified_coverage,true);assert.equal(v.rowsSaved,61);
 assert.equal(calls.length,4);assert.ok(operations.filter(o=>o.action!=="select").every(o=>!["wb_finance_daily_lines","wb_finance_daily_snapshots"].includes(o.table)));
});


// audit:1030: exact-day billed campaigns are confirmed, but most campaigns
// have no statistics. Full coverage stays false and no snapshot is written.
test("WB scheduled advertising accepts only fresh exact-day billing evidence and persisted SKU rows",async()=>{
 const target="2026-12-07",time=Date.parse("2026-12-08T05:42:11Z");
 class Clock extends Date{constructor(...a){super(...(a.length?a:[time]));}static now(){return time;}}
 const baseline={from:target,to:target,ids:[1,2,3],next:3,deferred:[3],excluded:[],stats:{1:100,2:40},rows_saved:2,
  ledger_at:"2026-12-08T05:30:00Z",ledger:{charges:{1:{amount:100,events:1},2:{amount:40,events:1}},total:140,events:2}};
 const headers={authorization:"Bearer local-fixture","X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":"/api/agents/wb-finance-ads-cron","X-Panda-Scheduler-Attempt":"2026-12-08T05:42"};
 const {classifyResult}=require("../infra/scheduler/status.mjs");
 async function run(cp=baseline,{rows=[{campaign_id:1,nm_id:9,spend:100},{campaign_id:2,nm_id:8,spend:40}],scheduled=true,category="WB_EMPTY_RESPONSE",snapshots=[]}={}){
  const queries=[];
  const db={from(table){
   let key;queries.push(table);
   const q={select:()=>q,gte:()=>q,lte:()=>q,eq:(k,v)=>{key=v;return q;},in:()=>q,order:()=>q,limit:()=>q,abortSignal:()=>q,
    maybeSingle:async()=>{assert.equal(table,"wb_sync_state");assert.equal(key,"wb_ad_fullstats_scheduler_span_"+target+"_"+target);return {data:{stage:"partial",last_message:JSON.stringify(cp)},error:null};},
    then:(resolve,reject)=>Promise.resolve({data:table==="wb_finance_ad_snapshots"?snapshots:rows,error:null}).then(resolve,reject)};
   return q;
  }};
  const f=fixture("wb-finance-ads-cron",{db,Date:Clock,adsResult:{ok:true,advertising:{ok:true,status:"waiting",diagnostic_code:category,provider_http_status:category==="RATE_LIMIT"?429:200,report_from:target,report_to:target}}});
  const response=await f.handlers.GET(f.request("GET",scheduled?headers:{authorization:"Bearer local-fixture"}));
  assert.equal(response.status,200);return {body:await response.json(),queries};
 }
 const {body}=await run();assert.equal(body.coverage_complete,false);assert.equal(body.recent_coverage_complete,false);
 assert.equal(body.wb_daily_accepted,true);assert.equal(body.warning_reports,28);assert.equal(body.report_warning.billed_confirmed,2);
 assert.equal(classifyResult("/api/agents/wb-finance-ads-cron",true,body,target,200).state,"complete");
 for(const bad of [{...baseline,from:"2026-12-06"},{...baseline,ledger_at:"2026-12-08T03:30:00Z"},{...baseline,deferred:[2,3]},{...baseline,stats:{1:100,2:0}},{...baseline,ledger:{charges:{},events:0,total:0}}]){
  const {body}=await run(bad);assert.equal(body.wb_daily_accepted,false);assert.equal(body.report_warning,null);
 }
 for(const bad of [[],[{campaign_id:2,nm_id:8,spend:0}],[{campaign_id:2,nm_id:null,spend:40}]]){
  assert.equal((await run(baseline,{rows:[{campaign_id:1,nm_id:9,spend:100},...bad]})).body.wb_daily_confirmation.state,"incomplete");
 }
 assert.equal((await run(baseline,{category:"RATE_LIMIT"})).body.wb_daily_accepted,false);
 const manual=await run(baseline,{scheduled:false});assert.equal(manual.body.wb_daily_accepted,undefined);assert.ok(!manual.queries.includes("wb_sync_state"));
 const full=await run(baseline,{snapshots:[{snapshot_day:target}]});assert.equal(full.body.wb_daily_accepted,true);assert.equal(full.body.report_warning.daily_coverage,"full");assert.equal(full.body.warning_reports,27);
});
