const assert=require("node:assert/strict");
const test=require("node:test");
const ts=require("typescript");
const src=require("node:fs").readFileSync("app/api/agents/ozon-finance-ads/worker.ts","utf8");
const code=ts.transpileModule(src.slice(src.indexOf("function campaignIds("),src.indexOf("// A single UUID"))+
 src.slice(src.indexOf("async function expenseFingerprint"),src.indexOf("export async function previewOzonSelection"))+
 src.slice(src.indexOf("function checkExpenseReport")),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const day="2026-12-22";
function fixture(ids){
 const tasks=Array.from({length:1000},(_,i)=>({id:i+1,job_id:4,day,date_to:day,campaign_id:String(10000+i),
  status:i<710?"complete":i<720?"requested":"pending",metrics_ready:i<710,rows_saved:0,last_error:null,report_uuid:i<720?"uuid":null}));
 const db={rpc:async()=>({data:{days:[],charges:[]}}),locked:false,log:[],tasks,from(name){
  const query={select(){return this},eq(){return this},lte(){return this},is(){return this},order(){return this},
   update(change){this.change=change;return this},
   maybeSingle(){return {data:name.endsWith("control")?(db.locked?null:{last_phase:"waiting"}):{id:4}}},
   range(a,b){return {data:name.endsWith("tasks")?tasks.slice(a,b+1):[{campaign_id:"10999"}]}},
   insert(row){db.log.push(row);return {error:db.auditFailure}},
   upsert(rows){db.added=rows;return {}},
   delete(){return this},in(field,batch){if(field==="status")return this;assert.equal(field,"id");db.removed.push(...batch);this.data=batch;return this}};
  return query;
 },removed:[]};
 const lib={};
 new Function("exports","createAdminClient","api","token","crypto",code+";exports.digest=expenseFingerprint;")(
  lib,()=>db,async(_,url)=>{assert.equal(url,"/api/client/statistics/expense/json?dateFrom="+day+"&dateTo="+day);
   return Response.json(db.override??{rows:ids.map(id=>({id,moneySpent:20}))})},async()=>"fixture",require("node:crypto").webcrypto);
 return {db,lib,run:async(expected=ids)=>lib.rebuildOzonQueue(day,"actor",await lib.digest(day,expected))};
}
test("Ozon rebuild preserves completed, live, failed, SKU and protected pending tasks",async()=>{
 const ids=Array.from({length:33},(_,i)=>String(10000+i)).concat("10901","12001");
 const {db,run}=fixture(ids);
 Object.assign(db.tasks[720],{status:"failed"});
 db.tasks[721].last_error="retry";db.tasks[722].rows_saved=2;db.tasks[723].report_uuid="active";db.tasks[724].metrics_ready=true;
 const result=await run([...ids].reverse());
 assert.deepEqual(result,{ok:true,selected:35,removed:273,added:1,total:728,completed:710});
 assert.deepEqual(db.added.map(r=>r.campaign_id),["12001"]);
 assert.ok(db.removed.every(id=>id>725&&id!==902&&id!==1000));
 assert.equal(db.log[0].details.remove.length,273);
});
test("Ozon rebuild rejects changed selection, blank report, mixed dates, missing audit and lease collision",async()=>{
 for(const mode of ["changed","empty","mixed","audit","busy","partial","date"]){
  const {db,run}=fixture(mode==="empty"?[]:["12345"]);
  if(mode==="mixed")db.tasks[0].day="2026-12-21";
  if(mode==="partial")db.override={rows:[{id:"12345",moneySpent:20},{moneySpent:30}]};
  if(mode==="date")db.override={rows:[{id:"12345",moneySpent:20,date:"2026-12-21"}]};
  db.auditFailure=mode==="audit";db.locked=mode==="busy";
  const attempt=run(mode==="changed"?["12346"]:undefined);
  if(["mixed","audit","partial","date"].includes(mode))await assert.rejects(attempt);
  else assert.equal((await attempt).ok,false);
  assert.deepEqual(db.removed,[]);assert.equal(db.added,undefined);
 }
});
