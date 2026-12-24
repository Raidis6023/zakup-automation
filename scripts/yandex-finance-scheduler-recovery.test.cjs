"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript");
const {NextRequest}=require("next/server");
const diagnostics=require("../infra/scheduler/diagnostics.mjs");
const {classifyResult,retryPolicy}=require("../infra/scheduler/status.mjs");
const route="/api/agents/yandex-finance-cron",workerPath="app/api/agents/yandex-finance-sync/route.ts";
const cronPath="app/api/agents/yandex-finance-cron/route.ts",helperPath="lib/yandex/finance-sync-diagnostics.ts";
const day="2026-12-09",from="2026-11-12",id="a1111111-2222-4333-8444-555555555555",remote="b1111111-2222-4333-8444-555555555555";
const secret="fixture-ym-cron",at=Date.parse("2026-12-10T01:24:07Z");
const warning="Предупреждение: ЯМ не включил листы услуг: Платное хранение. Их суммы не подтверждены; проверьте источник.";
const dateDays=(from,to)=>Array.from({length:Math.max(0,Math.round((Date.parse(to)-Date.parse(from))/86400000)+1)},(_,i)=>new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10));
function fixture({initial={},replies=[],dbError=null,publishFails=0,coverage=true,parseError=false,ads=[],onPromotion=null,hasToday=false}={}){
 let now=at,job={id,status:"loading",phase:"services_poll",date_from:from,date_to:day,report_id:remote,next_request_at:null,locked_until:null,error:warning,order_state:{pages:7},business_id:54321,services_base64:"c2VydmljZXM=",order_units_complete:false,...initial};
 let snapshots=hasToday;
 const calls=[],writes=[],queries=[],published=[],headers=[];
 class Clock extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
 const db={from(table){
  let action="read",patch=null,fields="",filters={},single=false;
  const q={
   select(v,opts){fields=v;return q;},eq(k,v){filters[k]=v;return q;},in(k,v){filters[k]=v;return q;},
   gte(k,v){filters["gte:"+k]=v;return q;},lte(k,v){filters["lte:"+k]=v;return q;},not(){return q;},or(){return q;},
   order(){return q;},limit(){return q;},abortSignal(){return q;},
   update(v){action="update";patch=v;return q;},insert(v){action="insert";patch=v;return q;},
   delete(){action="delete";return q;},upsert(v){action="upsert";patch=v;return q;},
   single(){single=true;return q;},maybeSingle(){single=true;return q;},
   then(resolve,reject){
    const value=(()=>{
     queries.push({table,action,fields,filters:{...filters}});
     if(dbError&&dbError(table,action,fields,filters))return {error:{code:"42501",message:"private SQL and ACMA:secret"},data:null};
     if(table==="yandex_finance_reports"){
      if(action==="update"){writes.push({table,patch:{...patch}});Object.assign(job,patch);return {data:single?{id:job.id}:null,error:null};}
      if(action==="insert"){writes.push({table,patch});job={...job,...patch};return {data:{...job},error:null};}
      const matches=(!filters.status||filters.status===job.status)&&(!filters.phase||filters.phase===job.phase)&&
       (!filters.id||filters.id===job.id)&&(!filters.date_from||filters.date_from===job.date_from)&&(!filters.date_to||filters.date_to===job.date_to)&&
       (filters.order_units_complete===undefined||filters.order_units_complete===job.order_units_complete);
      return {data:matches?{...job}:null,error:null};
     }
     if(table==="yandex_finance_daily_snapshots"){
      if(single)return {data:snapshots&&coverage?{source_report_id:job.id}:null,error:null};
      return {data:snapshots&&coverage?dateDays(from,day).map(snapshot_day=>({snapshot_day,captured_at:hasToday?"2026-12-09T01:00:00Z":undefined})):[],error:null};
     }
     if(table==="yandex_promotion_jobs")return {data:filters.day===day?ads:[],error:null};
     if(table==="yandex_promotion_control")return {data:{next_request_at:null},error:null};
     if(table==="yandex_finance_lines"||table==="yandex_finance_order_quantities"){writes.push({table,action,patch});return {data:[],count:1,error:null};}
     assert.fail("Unexpected table "+table);
    })();
    return Promise.resolve(value).then(resolve,reject);
   }
  };return q;
 },async rpc(name,args){
  assert.equal(name,"finance_publish_yandex_daily");assert.equal(args.p_report_id,job.id);
  assert.equal(job.status,"ready");published.push(args.p_report_id);
  if(publishFails-->0)return {error:{code:"23505",message:"private source SQL ACMA:secret"}};
  snapshots=true;return {data:28,error:null};
 }};
 const cache=new Map();
 function load(path){
  if(cache.has(path))return cache.get(path).exports;
  const mod={exports:{}};cache.set(path,mod);
  const source=ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const stub=name=>{
   if(name==="@/infra/scheduler/diagnostics.mjs")return diagnostics;
   if(name.endsWith("/finance-sync-diagnostics"))return load(helperPath);
   if(name.endsWith("/yandex-finance-sync/route"))return {POST:async req=>{headers.push(req.headers.get("X-Panda-Scheduler-Engine"));return load(workerPath).POST(req);}};
   if(name.endsWith("/yandex-finance-campaigns/worker"))return {advancePromotion:onPromotion??(async()=>assert.fail("Unexpected promotion generation"))};
   if(name.endsWith("/scheduler-v8-receipt"))return {withSchedulerV8Receipt:async(_route,_req,work)=>work()};
   if(name.endsWith("/november-finance-recovery"))return {recoveryStart:from,earlierRecoveryEnd:()=>new Date(Date.parse(from)-86400000).toISOString().slice(0,10),financeDays:dateDays};
   if(name.endsWith("/supabase/admin"))return {createAdminClient:()=>db};
   if(name.endsWith("/finance-access"))return {financeAccess:async()=>db};
   if(name.endsWith("/integrations/secrets"))return {getIntegrationSecret:async key=>key==="yandex_campaign_id"?"12345":"fixture-key"};
   if(name.endsWith("/finance-parser"))return {readFinanceWorkbook:(_bytes,_kind)=>({}),parseWorkbooks:(_a,_b,missing)=>{if(parseError)throw Object.assign(Error("ACMA:secret signed URL"),{parseReason:{code:"MISSING_HEADER",workbook:"services",sheet:"Размещение товаров и услуг",column:"AJ",row:5,field:"base_placement",value:"ACMA:secret signed URL"}});missing(["Платное хранение"]);return [{source:"expense",serviceDate:day}];}};
   if(name.endsWith("/finance-orders"))return {orderQuantities:()=>[]};
   if(name.endsWith("/yandex/finance"))return {validDate:d=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)};
   if(name==="xlsx")return {read:()=>({})};
   return require(name);
  };
  const fetcher=async(url,options)=>{
   calls.push({path:new URL(url).pathname,body:options.body??null});
   const result=replies.shift();if(result instanceof Error)throw result;
   assert.ok(result,"Unexpected provider call "+new URL(url).pathname);
   return typeof result==="function"?result(url,options):result;
  };
  const sleep=(fn,ms)=>{now+=ms;queueMicrotask(fn);};
  new Function("require","module","exports","Date","process","fetch","setTimeout",source)(stub,mod,mod.exports,Clock,{env:{CRON_SECRET:secret}},fetcher,sleep);
  return mod.exports;
 }
 const run=async(scheduled=true,background=false)=>{
  const h={authorization:"Bearer "+secret,...(scheduled?{"X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":route,"X-Panda-Scheduler-Attempt":"2026-12-10T01:24"}:{})};
  if(background)h["X-Panda-Scheduler-Background"]="1";
  const r=await load(cronPath).GET(new NextRequest("http://panda-web:3000"+route,{headers:h}));return {http:r.status,body:await r.json()};
 };
 const manual=async()=>{const r=await load(workerPath).POST(new NextRequest("http://panda-web:3000/api/agents/yandex-finance-sync",{method:"POST",headers:{authorization:"Bearer "+secret,"content-type":"application/json"},body:JSON.stringify({action:"advance",id})}));return {http:r.status,body:await r.json()};};
 return {run,manual,job:()=>job,calls,writes,queries,published,headers,advance:ms=>{now+=ms;}};
}
test("audit 1968: plain PostgREST errors identify the failed read, with no raw SQL or keys",async()=>{
 const f=fixture({dbError:(table,action)=>table==="yandex_finance_reports"&&action==="read"});
 const {http,body}=await f.run();
 assert.equal(http,503);assert.equal(body.diagnostic_code,"DATABASE");assert.equal(body.diagnostic_step,"finance_job_read");assert.equal(body.db_error_code,"42501");
 assert.equal(body.report_to,day);assert.equal(body.provider_http_status,null);assert.equal(f.calls.length,0);
 assert.ok(!JSON.stringify(body).includes("secret"));assert.equal(diagnostics.diagnosticFacts(body).context.db_error_code,"42501");
});
test("420 and 429 retain exact method, report UUID, status and deadline; poll same UUID after the limit",async()=>{
 for(const status of [420,429]){
  const f=fixture({replies:[new Response("ACMA:secret",{status,headers:{"retry-after":"900"}}),Response.json({status:"OK",result:{status:"PROCESSING",estimatedGenerationTime:240000}})]});
  const first=await f.run();assert.equal(first.http,status);assert.equal(first.body.worker_http,status);assert.equal(first.body.provider_http_status,status);
  assert.equal(first.body.diagnostic_code,"RATE_LIMIT");assert.equal(first.body.provider_path,"/v2/reports/info/{reportId}");assert.equal(first.body.report_id,remote);
  assert.equal(first.body.retryAt,new Date(at+900000).toISOString());assert.equal(f.job().status,"loading");assert.equal(f.job().phase,"services_poll");assert.equal(f.job().report_id,remote);assert.equal(f.job().error,warning);
  assert.ok(!JSON.stringify(first.body).includes("secret"));assert.equal(classifyResult(route,false,first.body,day,status).state,"waiting");
  const early=await f.run();assert.equal(early.body.diagnostic_code,"REPORT_NOT_READY");assert.equal(f.calls.length,1);
  f.advance(900000);const next=await f.run();assert.equal(next.http,200);assert.equal(next.body.provider_sub_status,"PROCESSING");assert.equal(next.body.report_id,remote);
  assert.equal(next.body.retryAt,new Date(at+1140000).toISOString());assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(c=>c.path==="/v2/reports/info/"+remote));assert.ok(f.headers.every(x=>x==="8"));
 }
});
test("provider rejection and transport diagnostics are specific, and the checkpoint is not discarded",async()=>{
 for(const [response,code] of [[Response.json({status:"ERROR",errors:[{message:"ACMA:secret"}]}),"REPORT_REJECTED"],[new TypeError("fetch failed"),"NETWORK"],[new Response("",{status:401}),"AUTH"]]){
  const f=fixture({replies:[response]});const {body}=await f.run();assert.equal(body.diagnostic_code,code);assert.equal(body.provider_path,"/v2/reports/info/{reportId}");
  assert.equal(body.report_id,remote);assert.equal(f.job().status,"loading");assert.equal(f.job().report_id,remote);assert.ok(!JSON.stringify(body).includes("secret"));
 }
});
test("only terminal FAILED/404 resets that provider report; the saved services workbook survives",async()=>{
 for(const response of [Response.json({status:"OK",result:{status:"FAILED",subStatus:"TOO_LARGE"}}),new Response("",{status:404})]){
  const f=fixture({initial:{phase:"orders_poll"},replies:[response]});const {body}=await f.run();
  assert.ok(["REPORT_GENERATION_FAILED","REPORT_NOT_FOUND"].includes(body.diagnostic_code));
  assert.equal(body.finance_phase,"orders_poll");assert.equal(body.report_id,remote);assert.equal(f.job().phase,"orders_request");assert.equal(f.job().report_id,null);
  assert.equal(f.job().status,"loading");assert.equal(f.job().services_base64,"c2VydmljZXM=");
 }
});
test("parse failure remains a retry of the existing orders report with services workbook intact",async()=>{
 const f=fixture({initial:{phase:"orders_poll"},parseError:true,replies:[Response.json({status:"OK",result:{status:"DONE",file:"https://reports.yandex.ru/signed-secret"}}),new Response("xlsx")]});
 const {body}=await f.run();assert.equal(body.diagnostic_code,"REPORT_PARSE_FAILED");assert.equal(body.diagnostic_step,"finance_parse");assert.equal(body.report_id,remote);
 assert.deepEqual(body.parse_reason,{code:"MISSING_HEADER",workbook:"services",sheet:"Размещение товаров и услуг",column:"AJ",row:5,field:"base_placement",format:"XLSX",source_file:"lib/yandex/finance-parser.ts",source_function:"parseWorkbooks"});
 assert.deepEqual(diagnostics.diagnosticFacts(body).context.parse_reason,body.parse_reason);
 assert.deepEqual(diagnostics.safeDiagnosticContext(diagnostics.diagnosticFacts(body).context).parse_reason,body.parse_reason);
 assert.ok(!JSON.stringify(body).includes("secret"));
 assert.equal(f.job().status,"loading");assert.equal(f.job().services_base64,"c2VydmljZXM=");assert.equal(f.published.length,0);assert.ok(!JSON.stringify(body).includes("secret"));
});
test("published ready source survives SQL error, preserves omitted-sheet warning and is reused without requesting another report",async()=>{
 const f=fixture({initial:{phase:"order_units_pull",order_state:{pages:7},services_base64:null},replies:[Response.json({orders:[]})],publishFails:1});
 const failed=await f.run();assert.equal(failed.http,503);assert.equal(failed.body.diagnostic_code,"DATABASE");assert.equal(failed.body.diagnostic_step,"finance_publish");assert.equal(failed.body.db_error_code,"23505");
 assert.equal(f.job().status,"ready");assert.equal(f.job().order_units_complete,true);assert.equal(f.job().error,warning);assert.equal(f.published.length,1);
 f.advance(15*60000);const next=await f.run();assert.equal(next.http,200);assert.equal(next.body.phase,"cached");assert.equal(next.body.coverage_complete,true);
 assert.equal(f.published.length,2);assert.equal(f.calls.length,1);assert.equal(classifyResult(route,true,next.body,day,200).state,"complete");
});
test("partial published coverage remains a real gap, not a success or invented zero",async()=>{
 const f=fixture({initial:{phase:"done",status:"ready",order_units_complete:true},coverage:false});
 const {body}=await f.run();assert.equal(body.coverage_complete,false);assert.equal(body.diagnostic_code,"REPORT_RECONCILIATION");assert.deepEqual(body.missing_report_days,[day]);
 assert.equal(classifyResult(route,true,body,day,200).state,"waiting");assert.equal(f.calls.length,0);
});
test("manual worker still returns original error and failed status on the manual path",async()=>{
 const f=fixture({replies:[new Response("",{status:429})]});const r=await f.manual();
 assert.equal(r.http,500);assert.match(r.body.error,/HTTP 429/);assert.equal(f.job().status,"failed");
 assert.equal(r.body.diagnostic_code,undefined);
});


test("parser reason sanitizer drops raw workbook values, arbitrary names and malformed coordinates",()=>{
 const value=diagnostics.safeYandexFinanceParseReason({code:"INVALID_NUMBER",workbook:"services",sheet:"ACMA:secret",column:"https://signed-url",row:999999999,field:"ACMA:secret",value:"private"});
 assert.deepEqual(value,{code:"INVALID_NUMBER",workbook:"services",sheet:null,column:null,row:null,field:null,format:"XLSX",source_file:"lib/yandex/finance-parser.ts",source_function:"parseWorkbooks"});
 assert.equal(diagnostics.safeYandexFinanceParseReason({code:"ACMA:secret"}),null);
});

test("a new scheduled finance job requests yesterday only",async()=>{
 const f=fixture({initial:{status:"missing",phase:"missing"},replies:[new Response(null,{status:429})]});
 await f.run();
 const start=f.writes.find(x=>x.patch.phase==="services_request");
 assert.equal(start.patch.date_from,day);
 assert.equal(start.patch.date_to,day);
});
test("yesterday's pending promotion gets a slot before another historical correction",async()=>{
 const seen=[];
 const f=fixture({initial:{phase:"done",status:"ready",order_units_complete:true,date_from:day},
  hasToday:true,ads:[{kind:"shows",status:"pending"}],onPromotion:async(scope,scheduled)=>{
   seen.push({...scope,scheduled});return {ok:true,phase:"requested"};
  }});
 const result=await f.run(true,true);
 assert.equal(result.body.phase,"promotion_turn");
 assert.equal(result.body.coverage_complete,false);
 assert.deepEqual(seen,[{from:day,to:day,scheduled:true}]);
 assert.equal(f.calls.length,0);
});
test("background work requires a published target and stops when no dates are due",async()=>{
 const f=fixture({initial:{phase:"done",status:"ready",order_units_complete:true}});
 assert.equal((await f.run(true,true)).body.daily_missing,true);
 assert.equal((await f.run()).body.coverage_complete,true);
 assert.equal((await f.run(true,true)).body.history_done,true);
 assert.equal(f.calls.length,0);
});
test("pending older finance poll gives one turn to yesterday and retains the finance checkpoint",async()=>{
 for(const date_to of [from,day]){
  const seen=[];
  const f=fixture({initial:{date_to},hasToday:true,ads:[{kind:"shows",status:"pending"}],
   replies:[Response.json({status:"OK",result:{status:"PENDING"}})],
   onPromotion:async scope=>{seen.push(scope);return {ok:true,phase:"requested"};}});
  const result=await f.run(true,true);
  assert.equal(result.body.provider_sub_status,"PENDING");
  assert.equal(result.body.report_id,remote);
  assert.deepEqual(seen,date_to===day?[]:[{from:day,to:day,waitingFinanceId:id}]);
  await f.run(true,true);
  assert.equal(f.calls.length,1);
  assert.equal(seen.length,date_to===day?0:1);
 }
});
