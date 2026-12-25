const fs=require("fs"),ts=require("typescript"),assert=require("node:assert/strict");
const {nextReportRetry,reportRetry}=require("../lib/ozon/report-retry.mjs");
const src=fs.readFileSync("app/api/agents/ozon-finance-ads/worker.ts","utf8");
const branch=src.slice(src.indexOf("    // Recover an exact recent external report"),src.indexOf("    if(!/^[A-Fa-f0-9-]{36}$/.test(uuid))"));
const code=ts.transpileModule("async function request(api,db,batch,nextReportRetry){let phase;const access='test',selected={id:5},task=batch[0],campaigns=batch.map(t=>t.campaign_id),scheduled=true,forceSingle=true,json=x=>x;"+branch+"return uuid}",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const request=new Function(code+";return request")();
async function run(ids,providerStatus,prior=null){
 const batch=ids.map((campaign_id,id)=>({campaign_id,id,last_error:prior,day:"2026-12-08",date_to:"2026-12-08"}));
 const filters={};let change;
 const db={from(table){assert.equal(table,"ozon_finance_ad_campaign_tasks");return {
 update(p){change=p;return this},eq(k,v){filters[k]=v;return this},is(k,v){filters[k]=v;return this},
 in(k,v){filters[k]=v;return this},select(){return {data:batch}}}}};
 const api=async(_,path,init)=>{assert.equal(init.method,"POST");throw Object.assign(Error("refused"),{providerStatus})};
 if(providerStatus!==400){
  await assert.rejects(request(api,db,batch,nextReportRetry),/refused/);
  assert.equal(change,undefined);return;
 }
 const result=await request(api,db,batch,nextReportRetry);
 assert.equal(result.phase,"report_terminal_error");
 assert.deepEqual(filters,{job_id:5,status:"pending",report_uuid:null,id:batch.map(x=>x.id)});
 assert.equal(change.status,ids.length===1?"failed":undefined);
 if(ids.length>1)assert.equal(change.last_error,"PANDA_OZON_SPLIT_HTTP_400");
 else assert.equal(reportRetry(change.last_error).count,prior?2:1);
 return change.last_error;
}
(async()=>{
 const one=["41047414"];
 await run(one,400,await run(one,400));
 await run(["41047414","23018681"],400);
 await run(["CPO_SELECTED"],400);
 for(const status of [401,403,429,500,undefined])await run(one,status);
 console.log("PASS isolated POST rejection, split, backoff, global failures");
})().catch(e=>{console.error(e);process.exitCode=1});
