const assert=require('node:assert/strict');
const fs=require('node:fs'),ts=require('typescript');
const src=fs.readFileSync('app/api/agents/ozon-finance-ads/worker.ts','utf8');
const start=src.indexOf('export function reportCsvFiles(');
const end=src.indexOf('\nasync function token()',start);
assert(start>=0&&end>start);
const snippet=src.slice(start,end);
const transpiled=ts.transpileModule(snippet,{compilerOptions:{
 target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS
}}).outputText;
const result={exports:{}};
new Function('exports','inflateRawSync','Buffer',transpiled)(result.exports,
 require('node:zlib').inflateRawSync,Buffer);
const parse=result.exports.reportCsvFiles;
function crc32(buf){
 let crc=0xffffffff;
 for(const b of buf){crc^=b;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 return (crc^0xffffffff)>>>0;
}
function oneEntryZip(id,txt){
 const name=Buffer.from(id+'.csv'),payload=Buffer.from(txt);
 const crc=crc32(payload);
 const local=Buffer.alloc(30);
 local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);
 local.writeUInt32LE(crc,14);local.writeUInt32LE(payload.length,18);
 local.writeUInt32LE(payload.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);
 central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);
 central.writeUInt16LE(20,6);central.writeUInt32LE(crc,16);
 central.writeUInt32LE(payload.length,20);central.writeUInt32LE(payload.length,24);
 central.writeUInt16LE(name.length,28);central.writeUInt32LE(0,42);
 const offset=local.length+name.length+payload.length;
 const directory=Buffer.concat([central,name]);
 const finish=Buffer.alloc(22);finish.writeUInt32LE(0x06054b50,0);
 finish.writeUInt16LE(1,8);finish.writeUInt16LE(1,10);
 finish.writeUInt32LE(directory.length,12);finish.writeUInt32LE(offset,16);
 return Buffer.concat([local,name,payload,directory,finish]);
}
const csv='sku;Расход, Р, с НДС\\n12345;123,45';
const zip=oneEntryZip('30008673',csv);
const providerZip=oneEntryZip('30008673_08.11.2026-08.11.2026',csv);
const recovered=parse(providerZip,['30008673','29796647'],true);
assert.equal(recovered.size,1);
assert.equal(recovered.get('30008673'),csv);
assert(!recovered.has('29796647'));
assert.throws(()=>parse(zip,['30008673','29796647']),/ZIP_MISSING|Invalid ZIP central directory/);
const parts=parse(zip,['30008673','29796647'],true);
assert.equal(parts.size,1);assert.equal(parts.get('30008673'),csv);
assert(!parts.has('29796647'));
const bad=Buffer.from(zip);bad[44]^=1;
assert.throws(()=>parse(bad,['30008673','29796647'],true),/ZIP CRC/);
assert.equal(parse(Buffer.from(csv),['30008673']).get('30008673'),csv);
assert(src.includes('const absent=batch.filter(x=>!files.has(x.campaign_id))'));
assert(src.includes('for(const item of absent)'));
assert(src.includes('OZON_AD_CRON_SECRET'));
assert(src.includes('lastHistorical'));
console.log('PASS Ozon ads: parse real Ozon dated ZIP filename, preserve verified CSVs, retry missing IDs, guard cron auth and prioritize recent history');

const crossdock=ts.transpileModule(fs.readFileSync('app/api/agents/ozon-finance-crossdock/route.ts','utf8'),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText;
async function crossdockResumeTest(){
 let run={run_id:'r1',status:'running',last_id:'',pages:0,last_error:null};
 let current=null,requests=[],items=new Map(),fail=true;
 const db={from(table){
  let action='select',value;
  const q={
   select(){return q},eq(){return q},in(){return q},order(){return q},limit(){return q},
   async maybeSingle(){return {data:table==='ozon_finance_crossdock_current'?current:run,error:null}},
   update(v){action='update';value=v;return q},
   then(resolve,reject){try{if(action==='update')run={...run,...value};return Promise.resolve({error:null}).then(resolve,reject)}catch(e){return Promise.reject(e).then(resolve,reject)}},
   async upsert(v){if(table==='ozon_finance_crossdock_current')current=v;else for(const item of v)items.set(item.supply_id+'|'+item.sku,item);return {error:null}}
  };return q;
 }};
 class Rate extends Error{constructor(path){super('HTTP 429');this.path=path;this.retryAt='2026-12-07T04:00:00Z';this.actual=true}}
 const handlers={
  '@/lib/server/ozon-seller-limits':{reserveSellerSlot:async()=>{},noteSellerLimit:path=>new Rate(path),observeSellerQuota:()=>{},OzonRateLimited:Rate},
  '@/lib/server/operation-guard':{exclusiveOperation:async(_,fn)=>fn()},
  '../../../../lib/integrations/secrets':{getOzonCredentials:async()=>({sellerClientId:'fixture',sellerApiKey:'fixture'})},
  '../../../../lib/supabase/admin':{createAdminClient:()=>db},
  'next/server':{NextResponse:{json:(body,options)=>Response.json(body,options)}}
 };
 const fetcher=async(url,options)=>{
  const path=new URL(url).pathname,body=JSON.parse(options.body);requests.push([path,body.last_id??'']);
  if(path==='/v3/supply-order/list')return Response.json({order_ids:[101],last_id:''});
  if(path==='/v3/supply-order/get')return Response.json({orders:[{order_id:101,supplies:[{supply_id:12,state:'IN_TRANSIT',is_crossdock:true,bundle_id:'b',storage_warehouse:{name:'warehouse'}}]}]});
  if(body.last_id==='')return Response.json({items:[{sku:7,quantity:3}],has_next:true,last_id:'page2'});
  if(fail){fail=false;return new Response('',{status:429})}
  return Response.json({items:[{sku:7,quantity:4}],has_next:false,last_id:''});
 };
 const exports={};
 new Function('exports','require','fetch','process',crossdock)(exports,name=>{assert.ok(handlers[name],name);return handlers[name]},fetcher,{env:{CRON_SECRET:'fixture'}});
 const req={headers:new Headers({authorization:'Bearer fixture','X-Panda-Scheduler-Attempt':'test'})};
 const first=await exports.GET(req);
 assert.equal(first.status,429);assert.equal(current,null);assert.equal(items.size,0);
 assert.ok(run.last_error.startsWith('PANDA_CROSSDOCK_V2:'));
 const second=await exports.GET(req);assert.equal(second.status,200);
 assert.equal((await second.json()).status,'complete');
 assert.equal(items.get('12|7').quantity,7);assert.equal(current.run_id,'r1');assert.equal(run.last_error,null);
 assert.equal(requests.filter(([path])=>path==='/v3/supply-order/list').length,1);
 assert.equal(requests.filter(([path])=>path==='/v3/supply-order/get').length,1);
 assert.equal(requests.filter(([path,cursor])=>path==='/v1/supply-order/bundle'&&cursor==='').length,1);
 console.log('PASS Scheduler 2.0: crossdock resumes exact bundle page after 429 and publishes verified quantity once');
}
crossdockResumeTest().catch(error=>{console.error(error);process.exitCode=1;});

const {reportState,nextReportRetry,reportRetry}=require("../lib/ozon/report-retry.mjs");
assert.equal(reportState("NOT_STARTED"),"poll");assert.equal(reportState("ERROR"),"terminal_error");assert.equal(reportState("OK"),"ready");const firstRetry=nextReportRetry(null,"uuid","ERROR",0);assert.equal(reportRetry(firstRetry.value).count,1);assert.equal(reportRetry(nextReportRetry(firstRetry.value,"uuid2","ERROR",Date.parse(firstRetry.retryAt)).value).count,2);


// The report list does not authorize coverage: reuse only exact CSV scope
// after the reporting day has closed and keep existing download validation.
const {reusableStatisticsReport}=require("../lib/ozon/report-retry.mjs");
const adNow=Date.parse("2026-12-08T01:20:00Z"),uuid="a1111111-2222-4333-8444-555555555555";
const meta={UUID:uuid,state:"OK",kind:"STATS",createdAt:"2026-12-07T22:00:00Z",request:{campaigns:["1001","1002"],dateFrom:"2026-12-07",dateTo:"2026-12-07",groupBy:"DATE"}};
const reuse=x=>reusableStatisticsReport({items:[{meta:x}]},["1002","1001"],"2026-12-07","2026-12-07",adNow);
assert.equal(reuse(meta).uuid,uuid);
assert.equal(reuse({...meta,state:"IN_PROGRESS"}).state,"IN_PROGRESS");
for(const invalid of [{...meta,kind:"ATTRIBUTION"},{...meta,state:"ERROR"},{...meta,createdAt:"2026-12-07T20:59:00Z"},{...meta,request:{...meta.request,campaigns:["1001"]}},{...meta,request:{...meta.request,groupBy:"NO_GROUP_BY"}},{...meta,request:{...meta.request,lang:"JSON"}},{...meta,request:{...meta.request,dateTo:"2026-12-06"}}])assert.equal(reuse(invalid),null);
assert.match(src,/\/api\/client\/statistics\/externallist\?page=1&pageSize=100/);
assert.match(src,/if\(scheduled&&!forceSingle&&!checking\?\.data\?\.length\)/);
console.log("PASS Ozon reuse: exact closed-period report, type, scope and freshness; no reuse of terminal or mismatched reports");


// Verify actual scheduled request branch, not merely the matching helper.
const begin=src.indexOf('    // Recover an exact recent external report before consuming another');
const finish=src.indexOf('    if(!/^[A-Fa-f0-9-]{36}$/.test(uuid))',begin);
assert(begin>=0&&finish>begin);
const branch=ts.transpileModule('async function choose(api,access,task,campaigns,scheduled,forceSingle,PerformanceLimit,reusableStatisticsReport){'+src.slice(begin,finish)+'\nreturn {uuid,reused};}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
let reviewPending=false;
const checkQuery={select(){return this},eq(){return this},in(){return this},is(){return this},limit(){return {data:reviewPending?[{}]:[]}}};
const choose=new Function('db',branch+'\nreturn choose;')({from(name){assert.equal(name,'ozon_cpc_review');return checkQuery;}});
async function verifyReportReuse(){
 const realNow=Date.now();
 const closed=new Date(realNow-86400000).toISOString().slice(0,10);
 // A closed period independent of the fixture machine's current date.
 const period=new Date(Date.parse(closed+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const m={...meta,createdAt:new Date(realNow-60000).toISOString(),request:{...meta.request,dateFrom:period,dateTo:period}};
 let calls=[];
 class Limit extends Error{}
 const api=async(_access,path)=>{calls.push(path);return Response.json(path.includes('externallist')?{items:[{meta:m}]}:{UUID:'b1111111-2222-4333-8444-555555555555'});};
 const task={day:period,date_to:period},campaigns=['1001','1002'];
 const selected=await choose(api,'fixture',task,campaigns,true,false,Limit,reusableStatisticsReport);
 assert.equal(selected.uuid,uuid);assert.equal(selected.reused.state,'OK');assert.equal(calls.length,1);
 calls=[];
 reviewPending=true;
 const fresh=await choose(api,'fixture',task,campaigns,true,false,Limit,reusableStatisticsReport);
 assert.equal(fresh.reused,null);assert.deepEqual(calls,['/api/client/statistics']);
 reviewPending=false;calls=[];
 const manual=await choose(api,'fixture',task,campaigns,false,false,Limit,reusableStatisticsReport);
 assert.equal(manual.reused,null);assert.deepEqual(calls,['/api/client/statistics']);
 calls=[];
 await choose(api,'fixture',task,campaigns,true,true,Limit,reusableStatisticsReport);
 assert.deepEqual(calls,['/api/client/statistics']);
 const denied=async(_access,path)=>{calls.push(path);throw new Limit('HTTP 429');};
 calls=[];
 await assert.rejects(choose(denied,'fixture',task,campaigns,true,false,Limit,reusableStatisticsReport),Limit);
 assert.equal(calls.length,1);
 console.log('PASS Ozon report request branch: reuse avoids POST; manual, failed-task and true quota paths preserve original safety');
}
verifyReportReuse().catch(error=>{console.error(error);process.exitCode=1;});


// Product campaign report supplies the known closed-day campaign scope
// without falling into the throttled generic campaign list.
const productCode=ts.transpileModule(fs.readFileSync('lib/ozon/campaign-metrics.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const productModule={exports:{}};new Function('module','exports',productCode)(productModule,productModule.exports);
const {productCampaignReportIds,dailyMoneySelection}=productModule.exports;
assert.deepEqual(productCampaignReportIds({rows:[{campaignId:'12345'},{id:'12346',title:'CPC'}]}),['12345','12346']);
assert.deepEqual(productCampaignReportIds({contentType:'text/csv',content:'ID кампании;Название кампании;Расход\n12345;CPC;1,50'}),['12345']);
assert.deepEqual(productCampaignReportIds({rows:[{campaignId:'12345'},{sku:'12346',id:'12346'}]}),[]);
assert.deepEqual(productCampaignReportIds({rows:[{campaignId:'12345'}],next:'more'}),[]);
const scopedDay="2026-12-07";
const testMoney=require("node:test");
testMoney("Ozon daily filter keeps revenue without spend and spend without sales, never clicks alone",async()=>{
 const expenses=[{id:"10001",moneySpent:"0,01"},{id:"10002",moneySpent:"0"},{id:"10003",moneySpent:"0"}];
 const products=Array.from({length:1000},(_,i)=>({campaignId:String(10000+i),date:scopedDay,orders:0,views:51,clicks:7,toCart:2,expense:"0"}));
 Object.assign(products[2],{orders:1,ordersMoney:"12,50"});
 Object.assign(products[3],{orders:2,sales:0});
 Object.assign(products[4],{orders:1,sales:"0.01"});
 Object.assign(products[5],{expense:1.5});
 const request=async path=>Response.json({rows:path.includes("/expense/")?expenses:products});
 const actual=await dailyMoneySelection(scopedDay,request);
 assert.deepEqual(actual.ids,["10001","10002","10004","10005"]);
 assert.equal(actual.paid.length,1);
 products[6].orders=3;
 assert.equal(await dailyMoneySelection(scopedDay,request),null);
 products[6].orders=0;products[6].date="2026-12-06";
 assert.equal(await dailyMoneySelection(scopedDay,request),null);
 assert.equal(await dailyMoneySelection(scopedDay,async()=>Response.json({rows:expenses,hasNext:true})),null);
 assert.equal(await dailyMoneySelection(scopedDay,async()=>Response.json({rows:[{id:"10001",moneySpent:"???"}]})),null);
});
testMoney("CPC imports positive products before the ledger, UUID discovery waits and then includes late expenses",async()=>{
 const rows=Array.from({length:1000},(_,i)=>({campaignId:String(10000+i),expense:i<9?1:0,sales:i===9?9:0}));
 let ledger=[];
 const request=async path=>Response.json({rows:path.includes("/expense/")?ledger:rows});
 assert.equal(await dailyMoneySelection(scopedDay,request),null);
 const first=await dailyMoneySelection(scopedDay,request,{},true);
 assert.equal(first.provisional,true);
 assert.deepEqual(first.ids,rows.slice(0,10).map(r=>r.campaignId));
 ledger=[{campaignId:"20000",moneySpent:11}];
 const last=await dailyMoneySelection(scopedDay,request);
 assert.equal(last.provisional,false);
 assert.deepEqual(last.ids,["20000",...first.ids]);
});
testMoney("Ozon all-zero confirmation never schedules a full list",async()=>{
 const response=await dailyMoneySelection(scopedDay,async()=>Response.json({rows:[{campaignId:"10001",expense:0,sales:0}]}));
 assert.deepEqual(response.ids,[]);
});
const emptyMetrics={expense:"0,00",views:0,clicks:"0",toCart:0,orders:0,sales:"0.00"};
const productRows=Array.from({length:1000},(_,i)=>({...emptyMetrics,campaignId:String(10000+i)}));
productRows[1].orders=1;
productRows[2].expense="1,35";
delete productRows[3].sales;
productRows[4].toCart=null;
productRows[5].date="2026-12-06";
productRows[6].models=1;
const productTrace={};
assert.deepEqual(productCampaignReportIds({rows:productRows},scopedDay,productTrace),["10001","10002","10003","10004","10005","10006"]);
assert.equal(productTrace.product_zero_skipped,994);
assert.equal(productCampaignReportIds({rows:productRows}).length,1000);
assert.deepEqual(productCampaignReportIds({rows:[productRows[0]]},scopedDay),["10000"]);
assert.deepEqual(productCampaignReportIds({rows:[productRows[0],productRows[1],{...productRows[0],clicks:1}]},scopedDay),["10000","10001"]);
assert.deepEqual(productCampaignReportIds("ID кампании;Расход;Показы;Клики;В корзину;Заказы;Выручка\n12345;0;0;0;0;0;0\n12346;0;0;0;0;1;0",scopedDay),["12346"]);
assert.deepEqual(productCampaignReportIds("ID кампании;Расход, Р, с НДС;Показы;Клики;В корзину;Продано товаров;Продажи в продвижении, ₽\n12345;0;0;0;0;0;0\n12346;0;0;0;0;0;90",scopedDay),["12346"]);
const prioritySource=src.slice(src.indexOf('let batch=(batchResult.data'),src.indexOf('if(!batch.length)throw new Error("Pending batch disappeared")'));
const priorityCode=ts.transpileModule('async function prioritize(db,batchResult,scheduled,forceSingle,task,selected,preferred=[]){'+prioritySource+'return batch}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const prioritize=new Function(priorityCode+';return prioritize')();
async function testPriority(){
 const original=Array.from({length:10},(_,id)=>({id,campaign_id:String(10000+id)}));
 const active=[original[8],{id:999,campaign_id:"10999"}];
 const db={from(table){return {select(){return this},eq(){return this},order(){return this},is(){return this},
   in(k,ids){assert.deepEqual(ids,["10008","10999"]);return this},limit(){return {data:active}}}}};
 const task={day:scopedDay,date_to:scopedDay};
 const batch=await prioritize(db,{data:original},true,false,task,{id:1});
 assert.deepEqual(batch.map(t=>t.id),[8,999,0,1,2,3,4,5,6,7]);
 assert.deepEqual(await prioritize(null,{data:original},true,true,task,{}),original);
 assert.deepEqual(await prioritize(null,{data:original},true,false,{...task,date_to:"2026-12-08"},{}),original);
}
testPriority().catch(error=>{console.error(error);process.exitCode=1;});
const discoveryBegin=src.indexOf('function campaignIds('),discoveryEnd=src.indexOf('export async function previewOzonSelection',discoveryBegin);
assert(discoveryBegin>=0&&discoveryEnd>discoveryBegin);
const discoveryCode=ts.transpileModule(src.slice(discoveryBegin,discoveryEnd),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const {readJobWait,jobWait}=require("../lib/ozon/report-retry.mjs");
const discoveryFactory=new Function('dailyMoneySelection','readJobWait','api','PerformanceLimit','productCampaignReportIds',discoveryCode+'\nreturn discoverCampaigns;').bind(null,dailyMoneySelection,readJobWait);
const retryJob=jobWait("2026-12-07T00:00:00Z");
const previewCode=ts.transpileModule(src.slice(discoveryBegin,src.indexOf("async function storeTasks",discoveryEnd)).replace("export async function","async function"),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const previewFactory=new Function("api","token","PerformanceLimit","productCampaignReportIds",previewCode+"\nreturn previewOzonSelection;");
async function testPreview(){
 class Limit extends Error{}
 const preview=previewFactory(async(_,path)=>{
  assert(path.includes("dateFrom="+scopedDay+"&dateTo="+scopedDay));
  assert(path.startsWith("/api/client/statistics/expense/json?")||path.startsWith("/api/client/statistics/campaign/product/json?"));
  return Response.json({rows:path.includes("expense/json")?[]:productRows});
 },async()=>"fixture",Limit,productCampaignReportIds);
 const result=await preview(scopedDay);
 assert.deepEqual([result.total,result.active,result.zero,result.unknown,result.selected,result.skipped],[1000,2,994,4,6,994]);
 assert.equal(result.dateConflict,true);
 assert.equal(result.missing,"выручка");
 assert(!JSON.stringify(result).includes("10001"));
 const throttled=previewFactory(async()=>{throw new Limit()},async()=>"fixture",Limit,productCampaignReportIds);
 await assert.rejects(throttled(scopedDay),Limit);
}
testPreview().catch(error=>{console.error(error);process.exitCode=1;});
async function verifyExpenseRetry(){
 const code=ts.transpileModule(src.slice(discoveryBegin,src.indexOf("async function markTask",discoveryEnd)).replace("export async function","async function"),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const build=new Function("dailyMoneySelection","api","PerformanceLimit","productCampaignReportIds","readJobWait","jobWait",code+"\nreturn storeTasks;").bind(null,dailyMoneySelection);
 const job={id:1,date_from:scopedDay,date_to:scopedDay},queued=[],paths=[];
 const seller={days:[],charges:[]};
 const db={rpc(name){assert.equal(name,"ozon_seller_campaigns");return {data:seller}},from(table){
  if(table==="ozon_finance_ad_sync_jobs")return {update(patch){return {eq(){Object.assign(job,patch);return {error:null}}}}};
  if(table==="app_audit_events")return {insert(){return {error:null}}};
  assert.equal(table,"ozon_finance_ad_campaign_tasks");
  return {upsert(rows){queued.push(...rows);return {error:null}}};
 }};
 let ready=false;
 const api=async(_,path)=>{
  paths.push(path);
  if(path.includes("expense/json"))return Response.json({rows:ready?productRows.slice(0,35).map(x=>({campaignId:x.campaignId,moneySpent:"2,30"})):[]});
  assert(path.includes("product/json"));
  return Response.json({rows:productRows.map(({campaignId},i)=>({campaignId,expense:0,orders:0,sales:i===999?1:0}))});
 };
 const run=()=>build(api,Error,productCampaignReportIds,readJobWait,jobWait)(db,job,"fixture",true);
 const first=await run();
 assert.equal(readJobWait(job.last_error),first);assert.equal(paths.length,0);
 assert.equal(queued.length,0);
 const second=await run();
 assert(Date.parse(second)>Date.parse(first));assert.equal(queued.length,0);
 ready=true;
 assert.equal(typeof await run(),"string");assert.equal(queued.length,0);
 assert.equal(paths.length,0,"mixed Performance IDs cannot create historical CPC jobs");
 seller.days=[scopedDay];
 seller.charges=["41047414","23018681"].map((campaign,i)=>({campaign,valid:true,cents:-100,type_id:"41",items:i?[{sku:"123"}]:[]}));
 const before=paths.length;
 assert.equal(await run(),1);
 assert.equal(queued.at(-1).campaign_id,"41047414");
 assert.equal(paths.length,before,"published Seller IDs bypass catalog discovery");
 seller.charges.push({campaign:"8814954",type_id:"54",valid:true,cents:-46000,items:[]});
 assert.equal(await run(),2);
 assert.deepEqual(queued.slice(-2).map(x=>x.campaign_id),["41047414","CPO_SELECTED"]);
}
verifyExpenseRetry().catch(error=>{console.error(error);process.exitCode=1;});
async function verifyDiscovery(){
 const job={date_from:'2026-12-07',date_to:'2026-12-07',last_error:retryJob},calls=[];
 class Limit extends Error{}
 const api=async(_auth,path)=>{calls.push(path);if(path.includes('expense/json'))return Response.json({rows:[{id:"12345",moneySpent:12}]});if(path.includes('product/json'))return Response.json({rows:[{campaignId:'12345',expense:12},{campaignId:'12346',sales:10}]});throw new Limit('HTTP 429');};
 assert.deepEqual(await discoveryFactory(api,Limit,productCampaignReportIds)('fixture',job,true),['12345','12346']);
 assert.equal(calls.length,2);assert.ok(!calls.some(path=>path.startsWith('/api/client/campaign?')));
 calls.length=0;
 const manual=async(_auth,path)=>{calls.push(path);if(path.includes("expense/json"))return Response.json({rows:[]});throw new Limit("HTTP 429");};
 await assert.rejects(discoveryFactory(manual,Limit,productCampaignReportIds)('fixture',job,false),Limit);
 assert.ok(calls[1].startsWith('/api/client/campaign?'));
 const limited=async()=>{throw new Limit("HTTP 429");};
 await assert.rejects(discoveryFactory(limited,Limit,productCampaignReportIds)('fixture',job,true),Limit);
 console.log('PASS Ozon dated campaign discovery: product report bypasses generic campaign list; manual and real quota unchanged');
}
verifyDiscovery().catch(error=>{console.error(error);process.exitCode=1;});


testProductCsvFallback();
function testProductCsvFallback(){
 assert.deepEqual(productCampaignReportIds('id;sku;expense\n12345;987654;12'),[]);
 assert.deepEqual(productCampaignReportIds('ID;Название кампании;Расход\n12345;CPC;10'),['12345']);
 const calls=[],job={date_from:'2026-12-07',date_to:'2026-12-07',last_error:retryJob};
 class Limit extends Error{}
 const api=async(_auth,path)=>{
  calls.push(path);
  if(path.includes('expense/json'))return Response.json({rows:[{id:"12345",moneySpent:10}]});
  if(path.includes('product/json'))return Response.json({rows:[]});
  if(path.includes('statistics/campaign/product?'))return new Response('ID кампании;Название кампании;Расход\n12345;CPC;10');
  throw new Limit('HTTP 429');
 };
 discoveryFactory(api,Limit,productCampaignReportIds)('fixture',job,true).then(ids=>{
  assert.deepEqual(ids,['12345']);assert.equal(calls.length,3);assert.ok(!calls.some(path=>path.startsWith('/api/client/campaign?')));
  console.log('PASS Ozon documented CSV fallback, no SKU confusion');
 }).catch(error=>{console.error(error);process.exitCode=1;});
}


// Verify the actual historical polling branch and the scheduled HTTP
// handler, not just the classification helpers. No production requests.
const {liveReportPolling,confirmedDailyCpc}=require("../lib/ozon/report-retry.mjs");
const {NextRequest}=require("next/server");
const scheduler=require("../infra/scheduler/status.mjs");
const ozRoute="/api/agents/ozon-finance-ads",ozDay="2026-12-09",ozTime=Date.parse("2026-12-10T02:10:00Z");
const closedAt="2026-12-09T21:00:00Z";
const statusRow={status:"complete",rows_saved:83,checked_at:"2026-12-09T22:00:00Z"};
assert.deepEqual(confirmedDailyCpc(statusRow,ozDay,ozTime),{day:ozDay,state:"verified",rows_saved:83,source:"cpc_sku_current"});
for(const invalid of [{...statusRow,status:"failed"},{...statusRow,rows_saved:0},{...statusRow,checked_at:"2026-12-09T20:59:59Z"},{...statusRow,checked_at:"2026-12-10T03:00:00Z"}])assert.equal(confirmedDailyCpc(invalid,ozDay,ozTime),null);
assert.equal(confirmedDailyCpc({...statusRow,status:"empty",rows_saved:0},ozDay,ozTime).rows_saved,0);
for(const [age,minutes] of [[0,1],[9,1],[10,3],[14,3],[15,10],[59,10],[60,30],[179,30],[180,60],[300,60]]){
 const check=liveReportPolling(new Date(ozTime-age*60000).toISOString(),undefined,ozTime);
 assert.equal(check.waitMinutes,age);assert.equal(check.delay,minutes*60000);
}
assert.equal(liveReportPolling(undefined,undefined,ozTime).delay,600000);
assert.equal(liveReportPolling(ozTime-60000,new Date(ozTime-200*60000).toISOString(),ozTime).delay,3600000);
const routeCode=ts.transpileModule(fs.readFileSync("app/api/agents/ozon-finance-ads/route.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
class OzClock extends Date{constructor(...a){super(...(a.length?a:[ozTime]));}static now(){return ozTime;}}
function ozRouteFixture({dailyRow=statusRow,dailyResult={ok:false,day:ozDay,state:"partial",rows_saved:2},history={ok:true,phase:"report_processing",report_id:uuid,report_from:ozDay,report_to:ozDay,diagnostic_code:"REPORT_NOT_READY",provider_http_status:200,provider_sub_status:"IN_PROGRESS",report_requested_at:new Date(ozTime-120*60000).toISOString(),retryAt:new Date(ozTime+1800000).toISOString()},http=200,full=false,unknownCounts=false}={}){
 let dailyCalls=0,historicalCalls=0,plans=0;
 const queries=[];
 const db={from(table){
  let filters={},fields="",count=false;const q={select(v,opts){fields=v;count=opts?.count==="exact";return q;},eq(k,v){filters[k]=v;return q;},neq(k,v){assert.equal(v,"archived");return q;},gte(){return q;},lte(){return q;},order(){return q;},limit(){return q;},
   maybeSingle:async()=>{
    queries.push({table,fields,filters:{...filters}});
    if(table==="ozon_finance_ad_sku_sync_status"){assert.equal(filters.day,ozDay);assert.equal(filters.source,"cpc_sku_current");return {data:dailyRow,error:null};}
    if(table==="ozon_finance_ad_sync_jobs"){assert.equal(filters.date_from,ozDay);assert.equal(filters.date_to,ozDay);return {data:unknownCounts?null:{id:5},error:null};}
    if(table==="ozon_finance_ad_campaign_tasks")return {data:{report_uuid:uuid,day:ozDay,date_to:ozDay,updated_at:new Date(ozTime-20*60000).toISOString()},error:null};
    assert.fail("Unexpected table "+table);
   },
   then(resolve,reject){
    queries.push({table,fields,filters:{...filters}});
    if(table==="ozon_verified_ad_days"){
     const rows=Array.from({length:28},(_,i)=>({day:new Date(Date.parse(ozDay)-i*86400000).toISOString().slice(0,10)}));
     return Promise.resolve({data:full?rows:rows.slice(1),error:null}).then(resolve,reject);
    }
    assert.equal(table,"ozon_finance_ad_campaign_tasks");assert.equal(count,true);assert.equal(filters.job_id,5);
    return Promise.resolve({count:filters.status==="complete"?17:filters.status==="failed"?4:50,error:null}).then(resolve,reject);
   }};
   return q;
 }};
 const mod={exports:{}};
 const deps=name=>{
  if(name.endsWith("/ozon-type-refresh"))return {refreshOzonTypes:async()=>{}};
  if(name.endsWith("/ozon-advertising-plan"))return {seedOzonAdvertising:async()=>{plans++;}};
  if(name.endsWith("/operation-guard"))return {exclusiveOperation:async(_key,fn)=>fn(),busyResponse:()=>assert.fail("Unexpected busy")};
  if(name.endsWith("/system-diagnostics"))return {observeRoute:async(_route,_req,fn)=>fn()};
  if(name.endsWith("/integrations/secrets"))return {getIntegrationStatuses:async()=>({ozonPerformance:{updatedAt:null}})};
  if(name.endsWith("/supabase/admin"))return {createAdminClient:()=>db};
  if(name.endsWith("/ozon-finance-ads-daily/worker"))return {runDailySkuAdvertising:async()=>{dailyCalls++;if(dailyResult.ok)dailyRow=statusRow;return dailyResult;}};
  if(name==="./worker")return {runHistoricalAdvertising:async()=>{historicalCalls++;return Response.json(Array.isArray(history)?history.shift():history,{status:http});}};
  if(name.endsWith("/report-retry.mjs"))return require("../lib/ozon/report-retry.mjs");
  if(name.endsWith("/diagnostics.mjs"))return require("../infra/scheduler/diagnostics.mjs");
  if(name.endsWith("/scheduler-v8-receipt"))return {withSchedulerV8Receipt:async(_route,_req,fn)=>fn()};
  if(name.endsWith("/finance-access"))return {financeAccess:async()=>{}};
  return require(name);
 };
 new Function("require","module","exports","Date","process",routeCode)(deps,mod,mod.exports,OzClock,{env:{CRON_SECRET:"fixture"}});
 return {queries,get dailyCalls(){return dailyCalls;},get historicalCalls(){return historicalCalls;},get plans(){return plans;},
  async run(v8=true){const headers={authorization:"Bearer fixture",...(v8?{"X-Panda-Scheduler-Engine":"8","X-Panda-Scheduler-Route":ozRoute,"X-Panda-Scheduler-Attempt":"2026-12-10T02:10"}:{})};
   const r=await mod.exports.GET(new NextRequest("http://panda-web:3000"+ozRoute,{headers}));return {http:r.status,body:await r.json()};}
 };
}
async function verifyOzonOperationalCompletion(){
 const isolated=ozRouteFixture({history:[
  {ok:true,phase:"report_terminal_error",report_retry_at:new Date(ozTime+900000).toISOString()},
  {ok:true,phase:"job_deferred",report_retry_at:new Date(ozTime+900000).toISOString()},
  {ok:true,phase:"report_requested",report_from:"2026-12-08",report_to:"2026-12-08"}
 ]});
 const resumed=await isolated.run();
 assert.equal(isolated.historicalCalls,3);
 assert.equal(resumed.body.phase,"report_requested");
 assert.equal(resumed.body.report_retry_at,undefined);
 const f=ozRouteFixture(),{body,http}=await f.run();
 assert.equal(http,200);assert.equal(body.ozon_daily_accepted,true);assert.equal(body.coverage_complete,false);assert.equal(body.history_missing_days,1);
 assert.equal(body.report_warning.kind,"OZON_ADVERTISING_PARTIAL");assert.equal(body.report_warning.cpc_rows,83);
 assert.equal(body.report_warning.campaigns_total,50);assert.equal(body.report_warning.campaigns_confirmed,17);assert.equal(body.report_warning.campaigns_pending,33);assert.equal(body.report_warning.campaigns_failed,4);
 assert.equal(body.report_warning.report_wait_minutes,120);assert.equal(body.report_warning.report_id,uuid);
 assert.equal(scheduler.classifyResult(ozRoute,true,body,ozDay,200).state,"complete");assert.equal(f.dailyCalls,0);assert.equal(f.historicalCalls,1);assert.equal(f.plans,1);
 const unknown=(await ozRouteFixture({unknownCounts:true}).run()).body;assert.equal(unknown.ozon_daily_accepted,true);assert.equal(unknown.report_warning.campaigns_total,null);
 const invalid=ozRouteFixture({dailyRow:{...statusRow,checked_at:"2026-12-09T20:00:00Z"}});
 const invalidBody=(await invalid.run()).body;assert.equal(invalidBody.ozon_daily_accepted,false);assert.equal(invalidBody.ozon_daily_confirmation.state,"incomplete");assert.equal(invalid.dailyCalls,1);assert.equal(invalid.historicalCalls,0);
 const fresh=ozRouteFixture({dailyRow:null,dailyResult:{ok:true,day:ozDay,state:"complete",rows_saved:83}});
 const freshBody=(await fresh.run()).body;assert.equal(freshBody.ozon_daily_accepted,true);assert.equal(fresh.dailyCalls,1);assert.equal(fresh.historicalCalls,0);
 const full=(await ozRouteFixture({full:true}).run()).body;assert.equal(full.coverage_complete,true);assert.equal(full.warning_reports,0);assert.equal(scheduler.classifyResult(ozRoute,true,full,ozDay,200).state,"complete");
 const quotaHistory={ok:false,phase:"ozon_global_quota",diagnostic_code:"RATE_LIMIT",provider_http_status:429,retryAt:new Date(ozTime+3600000).toISOString(),retry_scope:"provider"};
 const quota=await ozRouteFixture({history:quotaHistory,http:429}).run();assert.equal(quota.http,429);assert.equal(quota.body.ozon_daily_accepted,true);assert.equal(quota.body.coverage_complete,false);
 assert.equal(scheduler.classifyResult(ozRoute,false,quota.body,ozDay,429).state,"complete");assert.equal(quota.body.retryAt,quotaHistory.retryAt);
 const auth=await ozRouteFixture({history:{ok:false,phase:"auth_failed",diagnostic_code:"AUTH",provider_http_status:401},http:502}).run();
 assert.equal(auth.body.ozon_daily_accepted,false);assert.equal(scheduler.classifyResult(ozRoute,false,auth.body,ozDay,502).state,"failed");
 const legacy=await ozRouteFixture().run(false);assert.equal(legacy.body.ozon_daily_confirmation,undefined);
 console.log("PASS Ozon v8 route: exact-day CPC evidence, campaign counts, real 429/auth, stale proof rejected and coverage remains partial");
}
verifyOzonOperationalCompletion().catch(error=>{console.error(error);process.exitCode=1;});

const compiledWorker=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
async function verifyLiveOzonPolling(){
 for(const [scheduled,rediscover] of [[true,false],[false,false],[true,true]]){
  const started=new Date(ozTime-200*60000).toISOString(),task={id:1,job_id:5,campaign_id:"12345",day:ozDay,date_to:ozDay,status:"requested",report_uuid:uuid,last_error:null,updated_at:started};
  const calls=[],writes=[];
  const job={id:5,date_from:ozDay,date_to:ozDay,status:"running",last_error:null};
  if(rediscover){
    Object.assign(job,{rediscover:true,status:"pending"});
    Object.assign(task,{status:"pending",report_uuid:null});
  }
  const db={rpc(name){
    assert.equal(name,"ozon_seller_campaigns");
    return {data:{days:[ozDay],charges:[{type_id:"41",campaign:"12345",valid:true,cents:-100,items:[{sku:"30001",expense:2}]}]}};
  },from(table){
   let fields="",action="read",patch=null,filters={},count=false,single=false;
   const q={select(v,opts){fields=v;count=opts?.count==="exact";return q;},eq(k,v){filters[k]=v;return q;},neq(k,v){assert.equal(v,k==="campaign_id"?"CPO_SELECTED":"archived");return q;},gte(){return q;},lte(){return q;},in(){return q;},order(){return q;},limit(){return q;},or(){return q;},is(){return q;},
    update(v){action="update";patch=v;return q;},maybeSingle(){single=true;return q;},
    then(resolve,reject){
     const result=(()=>{
      if(rediscover){
       if(table==="ozon_finance_ad_sync_jobs"){
         if(action==="update"){assert.equal(patch.status,"running");assert.equal(patch.rediscover,false);}
         return {data:[job],error:null};
       }
       if(table==="ozon_seller_ad_coverage")return {data:[{day:ozDay}],error:null};
       if(table==="ozon_cpc_review")return {data:[{campaign:"12345"}],error:null};
       if(table==="ozon_finance_ad_campaign_tasks"){
        if(action==="update"){assert.equal(patch.status,"requested");assert.equal(patch.report_uuid,uuid);return {data:[{id:1}],error:null};}
        if(count)return {count:1,error:null};
        if(single)return {data:null,error:null};
        if(["failed","complete"].includes(filters.status))return {data:[],error:null};
        return {data:[task],error:null};
       }
      }
      if(action==="update"){writes.push({table,patch});assert.equal(table,"ozon_finance_ad_worker_control","a live UUID must not be reset or replaced");return {data:single?{account_key:"main"}:null,error:null};}
      if(table==="ozon_finance_ad_sync_jobs")return {data:job,error:null};
      if(table==="ozon_seller_ad_coverage")return {data:[],error:null};
      if(table==="ozon_finance_ad_campaign_tasks"){
       if(count)return {count:1,error:null};
       if(filters.status==="complete")return {data:[],error:null};
       if(single)return {data:{job_id:5},error:null};
       return {data:[task],error:null};
      }
      assert.fail("Unexpected "+table);
     })();return Promise.resolve(result).then(resolve,reject);
    }};
    return q;
  }};
  const mod={exports:{}};
  const deps=name=>{
   if(name.endsWith("/ozon-performance-token"))return {getPerformanceToken:async()=>"fixture",PerformanceTokenFailure:class extends Error{}};
   if(name.endsWith("/report-retry.mjs"))return require("../lib/ozon/report-retry.mjs");
   if(name.endsWith("/integrations/secrets"))return {getOzonCredentials:async()=>({performanceClientId:"id",performanceClientSecret:"secret"})};
   if(name.endsWith("/queue-priority"))return {nextBatch(){assert.fail("Live UUID must bypass priority selection")}};
   if(name.endsWith("/campaign-metrics"))return productModule.exports;
   if(name.endsWith("/supabase/admin"))return {createAdminClient:()=>db};
   return require(name);
  };
  const fetcher=async(url,init)=>{calls.push({path:new URL(url).pathname,method:init.method??"GET"});return Response.json({UUID:uuid,state:"NOT_STARTED",createdAt:started});};
  new Function("require","module","exports","Date","process","fetch",compiledWorker)(deps,mod,mod.exports,OzClock,{env:{CRON_SECRET:"fixture"}},fetcher);
  const r=await mod.exports.runHistoricalAdvertising(new NextRequest("http://panda-web:3000"+ozRoute,{headers:{authorization:"Bearer fixture",...(scheduled?{"X-Panda-Scheduler-Attempt":"test"}:{})}}));
  const result=await r.json();assert.equal(r.status,200);if(rediscover){
    assert.equal(result.phase,"report_requested");
    assert.deepEqual(calls,[{path:"/api/client/statistics",method:"POST"}]);
    console.log("PASS Ozon rediscovery with Seller coverage still dispatches pending reviews");
    continue;
  }
  assert.equal(result.phase,"report_processing");assert.equal(result.report_id,uuid);
  assert.deepEqual(calls,[{path:"/api/client/statistics/"+uuid,method:"GET"}]);
  const delay=scheduled?3600000:180000;assert.equal(result.retryAt,new Date(ozTime+delay).toISOString());
  assert.equal(writes.at(-1).patch.retry_after,new Date(ozTime+delay).toISOString());
  if(scheduled)assert.equal(result.report_wait_minutes,200);
 }
 console.log("PASS Ozon real worker: aged live UUID polled once, persisted cooldown, no regenerated report, manual cadence retained");
}
verifyLiveOzonPolling().catch(error=>{console.error(error);process.exitCode=1;});
testMoney("daily CPC requires exact per-campaign SKU sums including sales-only campaigns",async()=>{
 const src=fs.readFileSync('app/api/agents/ozon-finance-ads-daily/worker.ts','utf8');
 const code=ts.transpileModule(src.slice(src.indexOf('export function matchesProductCosts'),src.indexOf('function normalize(')),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={};new Function('exports',code)(mod);
 const raw=[{campaignId:"10001",expense:"1,11",sales:0},{campaignId:"10002",expense:2,sales:1},{campaignId:"10003",expense:0,sales:5}];
 const get=()=>dailyMoneySelection(scopedDay,async path=>Response.json({rows:path.includes("/expense/")?[]:raw}),{},true);
 const report=await get();
 const check=(values,r=report)=>mod.matchesProductCosts(r.costs,r.ids,values.map(([campaign_id,expense_rub])=>({campaign_id,expense_rub})));
 const rows=[["10001",1],["10001",0.11],["10002",2],["10003",0]];
 assert.equal(check(rows),true);
 assert.equal(check(rows.slice(0,3)),false);
 assert.equal(check([["10001",2],["10002",1.11],["10003",0]]),false);
 assert.equal(check([...rows,["10004",0]]),false);
 raw.push(raw[0]);assert.equal(check(rows,await get()),false);
});

testMoney("Ozon CPC reads archived campaigns beyond first page and rejects repeated cursors",async()=>{
 const src=fs.readFileSync('app/api/agents/ozon-finance-ads-daily/worker.ts','utf8');
 const code=ts.transpileModule(src.slice(src.indexOf('const isId='),src.indexOf('async function discoverCampaigns(')),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const mod={};new Function('exports',code)(mod);
 const rows=Array.from({length:1505},(_,i)=>({campaignId:String(10000+i),state:'ARCHIVED',paymentType:'CPC',advObjectType:'SKU'}));
 assert.equal(mod.campaignIdsFromReport({rows}).length,1505);
 const callback=async path=>Response.json(path.includes('pageToken=')?{rows:[{campaignId:'12346',expense:4,sales:0}]}:{nextPageToken:'two',rows:[{campaignId:'12345',expense:1,sales:0}]});
 const full=await dailyMoneySelection(scopedDay,callback);
 assert.deepEqual(full.ids,['12345','12346']);
 assert.equal(await dailyMoneySelection(scopedDay,()=>callback('')),null);
});
