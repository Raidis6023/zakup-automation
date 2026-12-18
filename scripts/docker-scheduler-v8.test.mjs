import {testStdio,stopRunner,windowsFixture,replaceClock} from "./scheduler-test-platform.mjs";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {readFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import {randomBytes} from "node:crypto";
import {createStatus,STAGES} from "../infra/scheduler/status.mjs";
import {LANES,workerLane,laneConflict,parallelSafety,reserveLedgerAttempt,finishLedgerAttempt,cancelLedgerAttempt,UNCONFIRMED_ATTEMPT} from "../infra/scheduler/schedule.mjs";
const plan="/api/agents/ozon-finance-plan",ozonAds="/api/agents/ozon-finance-ads",wb="/api/wb/daily-sync",wbAds="/api/agents/wb-finance-ads-cron",ym="/api/yandex/daily-sync",ymAds="/api/agents/yandex-finance-campaigns-cron",ymFinance="/api/agents/yandex-finance-cron";
const routes=[plan,ozonAds,wb,wbAds,ym,ymAds],key="2026-11-27T02:00",day="2026-11-27";
assert.equal(LANES.length,6);
assert.equal(new Set(routes.map(workerLane)).size,6);
assert.ok(STAGES.every(([,route])=>workerLane(route)));
assert.ok(laneConflict(ymFinance,ymAds));
assert.ok(!laneConflict(ym,ymAds));
assert.ok(!laneConflict(wb,wbAds));
assert.ok(laneConflict(ozonAds,"/api/agents/ozon-finance-ads-retry-morning"));
{
 const l={};for(const r of routes)assert.equal(reserveLedgerAttempt(l,key,key,r),true);
 assert.equal(l[key].filter(x=>x===UNCONFIRMED_ATTEMPT).length,6);
 assert.equal(reserveLedgerAttempt(l,key,key,wbAds),false);
 finishLedgerAttempt(l,key,plan);
 cancelLedgerAttempt(l,key,key,ozonAds);
 assert.deepEqual(parallelSafety(l,new Map()).lanes.sort(),["wildberries_ads","wildberries_core","yandex_market_ads","yandex_market_core"]);
 assert.ok(parallelSafety({[key]:[UNCONFIRMED_ATTEMPT]},new Map()).blocked);
}
const state=await mkdtemp(join(tmpdir(),"panda-v8-")),clock=join(state,"clock"),reportFile=join(state,"marketplace-status.json"),ledgerFile=join(state,"ledger.json");
const runner=fileURLToPath(new URL("../infra/scheduler/runner.mjs",import.meta.url));
const secret=randomBytes(32).toString("hex"),held=new Map(),calls=[];
let allowReceipt=false,child,closed,logs="";
const backgroundHeaders=[],ozonBackgroundHeaders=[];
const send=(res,body,status=200,headers={})=>{res.writeHead(status,{"Content-Type":"application/json",...headers});res.end(JSON.stringify(body));};
const server=createServer((req,res)=>{
 assert.equal(req.headers.authorization,"Bearer "+secret);
 if(req.url==="/api/internal/scheduler-diagnostics"){
  if(req.method==="GET"){send(res,{ok:true,controlProtocol:1,control:null,requests:[]});return;}
  let raw="";req.on("data",c=>raw+=c);req.on("end",()=>{
   const p=JSON.parse(raw);
   if(p.action==="reconcile_lane"){
    assert.equal(p.route,wbAds);assert.equal(p.attemptKey,key);assert.equal(p.targetDay,"2026-11-26");
    send(res,allowReceipt?{ok:true,verified:true,state:"waiting",retryAt:"2026-11-27T03:30:00Z"}:{ok:true,verified:false});return;
   }
   send(res,{ok:true});
  });return;
 }
 assert.ok(routes.includes(req.url));assert.equal(req.headers["x-panda-scheduler-engine"],"8");
 assert.equal(req.headers["x-panda-scheduler-route"],req.url);
 assert.ok(!held.has(req.url));calls.push(req.url);held.set(req.url,res);
 if(req.url===wbAds)backgroundHeaders.push(req.headers["x-panda-scheduler-background"]??null);
 if(req.url===ozonAds)ozonBackgroundHeaders.push(req.headers["x-panda-scheduler-background"]??null);
});
async function until(fn){for(let i=0;i<500;i++){if(await fn())return;await sleep(20);}throw Error("v8 fixture timed out: "+logs.slice(-1800));}
const readReport=async()=>JSON.parse(readFileSync(reportFile,"utf8"));
const readLedger=async()=>JSON.parse(readFileSync(ledgerFile,"utf8"));
async function setClock(value){await writeFile(clock+".tmp",value);await replaceClock(clock+".tmp",clock);}
function start(){
 child=spawn(process.execPath,["--import",pathToFileURL(join(state,"fixture.mjs")).href,runner],{env:{PATH:process.env.PATH,INTERNAL_APP_URL:"http://panda-web:3000",SCHEDULER_ENABLED:"CUTOVER_CONFIRMED",CRON_SECRET_FILE:join(state,"secret"),SCHEDULER_STATE_DIR:state},stdio:testStdio});
 closed=once(child,"close");for(const stream of [child.stdout,child.stderr])stream.on("data",d=>logs+=d);
}
function reply(route,body,status=200,headers={}){const res=held.get(route);assert.ok(res);held.delete(route);send(res,body,status,headers);}
try{
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const origin="http://127.0.0.1:"+server.address().port;
 await writeFile(join(state,"secret"),secret,{mode:0o600});
 await writeFile(join(state,"fixture.mjs"),windowsFixture+"import {readFileSync} from 'node:fs';\nconst D=Date;globalThis.Date=class extends D{constructor(...a){super(...(a.length?a:[Date.now()]));}static now(){return D.parse(readFileSync("+JSON.stringify(clock)+",'utf8'));}};\nconst f=fetch;globalThis.fetch=(u,o)=>{if(new URL(u).origin!=='http://panda-web:3000')throw Error('wrong origin');return f("+JSON.stringify(origin)+"+new URL(u).pathname,o);};const t=setInterval;globalThis.setInterval=(f,m)=>t(f,m===10000?30:m);");
 await setClock(key+":00Z");
 const initial=createStatus(day);for(const [r,s] of Object.entries(initial.stages))s.state=routes.includes(r)?"pending":"complete";
 await writeFile(reportFile,JSON.stringify(initial));start();
 await until(()=>held.size===6);
 const inFlight=await readLedger();assert.equal(inFlight[key].filter(x=>x===UNCONFIRMED_ATTEMPT).length,6);
 assert.deepEqual((await readReport()).quarantinedLanes,[]);
 reply(plan,{ok:true});
 reply(ozonAds,{ok:false,diagnostic_code:"RATE_LIMIT"},429,{"Retry-After":"3600"});
 reply(wb,{ok:true,dataSync:{ok:true}});
 reply(ym,{ok:true,steps:{sales_daily:{body:{ok:true}}}});
 reply(ymAds,{ok:true,coverage_complete:true});
 await until(async()=>{const r=await readReport(),l=await readLedger();return [plan,wb,ym,ymAds].every(p=>r.stages[p].state==="complete")&&r.stages[ozonAds].state==="waiting"&&l[key].filter(x=>x===UNCONFIRMED_ATTEMPT).length===1;});
 assert.equal((await readReport()).blocked,false);
 child.kill("SIGKILL");await closed;held.get(wbAds)?.destroy();held.delete(wbAds);
 // Lost advertising response: the exact marker persists, but even the same
 // marketplace's core lane is allowed to run after restart.
 const next=await readReport();next.stages[wb].state="pending";next.stages[wb].updatedAt=null;
 await writeFile(reportFile,JSON.stringify(next));await setClock("2026-11-27T02:20:00Z");start();
 await until(()=>held.has(wb));
 const isolated=await readReport();assert.equal(isolated.blocked,false);assert.deepEqual(isolated.quarantinedLanes,["wildberries_ads"]);
 assert.ok(!isolated.isolatedRoutes.includes(wb));assert.equal(calls.filter(r=>r===wbAds).length,1);assert.equal(calls.filter(r=>r===ozonAds).length,1);
 reply(wb,{ok:true,dataSync:{ok:true}});
 await until(async()=>(await readReport()).stages[wb].state==="complete");
 allowReceipt=true;await setClock("2026-11-27T02:22:00Z");
 await until(async()=>{const r=await readReport(),l=await readLedger();return r.quarantinedLanes.length===0&&r.stages[wbAds].state==="waiting"&&!Object.values(l).flat().includes(UNCONFIRMED_ATTEMPT);});
 assert.equal(calls.filter(r=>r===wbAds).length,1,"receipt cooldown remains binding");
 // Verify the live runner, not just classification helpers. The daily
 // result is accepted while actual coverage is still false. A background
 // request stays complete, and an actual 429 controls its next deadline.
 await setClock("2026-11-27T03:30:00Z");
 await until(()=>held.has(wbAds)&&held.has(ozonAds));
 const ozPartial={kind:"OZON_ADVERTISING_PARTIAL",report_day:"2026-11-26",daily_coverage:"cpc_verified",cpc_rows:83,campaigns_total:50,campaigns_confirmed:17,campaigns_pending:33,campaigns_failed:4,progress_day:"2026-11-26"};
 const ozBody={ok:true,scheduler_v2:true,daily_sku:{ok:true},coverage_complete:false,history_missing_days:1,ozon_daily_accepted:true,ozon_daily_confirmation:{state:"verified",day:"2026-11-26",rows_saved:83},warning_reports:1,report_warning:ozPartial,retry_scope:"history"};
 reply(ozonAds,ozBody);
 const partial={kind:"WB_ADVERTISING_PARTIAL",report_day:"2026-11-26",daily_coverage:"billing_verified",billed_campaigns:11,billed_confirmed:11,pending_campaigns:364};
 reply(wbAds,{ok:true,coverage_complete:false,wb_daily_accepted:true,wb_daily_confirmation:{state:"billing_verified",day:"2026-11-26"},warning_reports:28,report_warning:partial,advertising:{ok:true,status:"waiting"}});
 await until(async()=>{const r=await readReport(),l=await readLedger();return r.stages[wbAds].state==="complete"&&r.stages[wbAds].warning?.kind==="WB_ADVERTISING_PARTIAL"&&!Object.values(l).flat().includes(UNCONFIRMED_ATTEMPT);});
 const accepted=(await readReport()).stages[wbAds];
 assert.equal(accepted.retryAt,"2026-11-27T03:45:00.000Z");
 assert.deepEqual(backgroundHeaders,[null,null]);
 const ozAccepted=(await readReport()).stages[ozonAds];assert.equal(ozAccepted.state,"complete");assert.equal(ozAccepted.warning.kind,"OZON_ADVERTISING_PARTIAL");assert.equal(ozAccepted.retryAt,"2026-11-27T03:35:00.000Z");
 assert.deepEqual(ozonBackgroundHeaders,[null,null]);
 await setClock("2026-11-27T03:35:00Z");await until(()=>held.has(ozonAds));
 assert.equal(ozonBackgroundHeaders.at(-1),"1");
 assert.equal((await readReport()).stages[ozonAds].state,"complete");assert.equal((await readReport()).stages[ozonAds].attempts,ozAccepted.attempts);
 reply(ozonAds,{...ozBody,report_warning:{...ozPartial,campaigns_confirmed:20,campaigns_pending:30},retryAt:"2026-11-27T04:35:00Z"});
 await until(async()=>{const r=await readReport(),l=await readLedger();return r.stages[ozonAds].state==="complete"&&r.stages[ozonAds].retryAt==="2026-11-27T04:35:00.000Z"&&r.stages[ozonAds].warning.campaigns_confirmed===20&&!Object.values(l).flat().includes(UNCONFIRMED_ATTEMPT);});
 await setClock("2026-11-27T03:44:00Z");await sleep(100);
 assert.ok(!held.has(wbAds));
 await setClock("2026-11-27T03:45:00Z");await until(()=>held.has(wbAds));
 assert.equal(backgroundHeaders.at(-1),"1");
 const during=(await readReport()).stages[wbAds];
 assert.equal(during.state,"complete");assert.equal(during.attempts,accepted.attempts);
 reply(wbAds,{ok:false,diagnostic_code:"RATE_LIMIT",retryAt:"2026-11-27T04:45:00Z"},429);
 await until(async()=>{const r=await readReport(),l=await readLedger();return r.stages[wbAds].state==="complete"&&r.stages[wbAds].retryAt==="2026-11-27T04:45:00.000Z"&&!Object.values(l).flat().includes(UNCONFIRMED_ATTEMPT);});
 assert.equal((await readReport()).stages[wbAds].warning.kind,"WB_ADVERTISING_PARTIAL");
 await setClock("2026-11-27T04:35:00Z");await until(()=>held.has(ozonAds));
 reply(ozonAds,{...ozBody,coverage_complete:true,history_missing_days:0,warning_reports:0,report_warning:null});
 await until(async()=>{const r=await readReport(),l=await readLedger();return r.stages[ozonAds].state==="complete"&&r.stages[ozonAds].warning===null&&r.stages[ozonAds].retryAt===null&&!Object.values(l).flat().includes(UNCONFIRMED_ATTEMPT);});
 await setClock("2026-11-27T04:45:00Z");await until(()=>held.has(wbAds));
 reply(wbAds,{ok:true,coverage_complete:true,advertising:{ok:true,status:"complete"}});
 await until(async()=>{const r=await readReport(),l=await readLedger();return r.stages[wbAds].state==="complete"&&r.stages[wbAds].warning===null&&r.stages[wbAds].retryAt===null&&!Object.values(l).flat().includes(UNCONFIRMED_ATTEMPT);});
 // Windows terminates Node immediately on kill. Exercise the same drain handler via IPC there.
 stopRunner(child);
 assert.equal((await closed)[0],0);
 assert.ok(!logs.includes(secret));
 console.log("PASS scheduler v8: six simultaneous lanes, serialized journal, 429 isolation, SIGKILL isolation and exact receipt recovery");
}finally{
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill("SIGKILL");await closed;}
 server.closeAllConnections();server.close();await rm(state,{recursive:true,force:true});
}
