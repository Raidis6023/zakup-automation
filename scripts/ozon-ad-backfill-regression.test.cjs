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
assert.match(src,/if\(scheduled&&!forceSingle\)/);
console.log("PASS Ozon reuse: exact closed-period report, type, scope and freshness; no reuse of terminal or mismatched reports");


// Verify actual scheduled request branch, not merely the matching helper.
const begin=src.indexOf('    // Recover an exact recent external report before consuming another');
const finish=src.indexOf('    if(!/^[A-Fa-f0-9-]{36}$/.test(uuid))',begin);
assert(begin>=0&&finish>begin);
const branch=ts.transpileModule('async function choose(api,access,task,campaigns,scheduled,forceSingle,PerformanceLimit,reusableStatisticsReport){'+src.slice(begin,finish)+'\nreturn {uuid,reused};}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const choose=new Function(branch+'\nreturn choose;')();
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
const {productCampaignReportIds}=productModule.exports;
assert.deepEqual(productCampaignReportIds({rows:[{campaignId:'12345'},{id:'12346',title:'CPC'}]}),['12345','12346']);
assert.deepEqual(productCampaignReportIds({contentType:'text/csv',content:'ID кампании;Название кампании;Расход\n12345;CPC;1,50'}),['12345']);
assert.deepEqual(productCampaignReportIds({rows:[{campaignId:'12345'},{sku:'12346',id:'12346'}]}),[]);
assert.deepEqual(productCampaignReportIds({rows:[{campaignId:'12345'}],next:'more'}),[]);
const discoveryBegin=src.indexOf('function campaignIds('),discoveryEnd=src.indexOf('async function storeTasks',discoveryBegin);
assert(discoveryBegin>=0&&discoveryEnd>discoveryBegin);
const discoveryCode=ts.transpileModule(src.slice(discoveryBegin,discoveryEnd),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const discoveryFactory=new Function('api','PerformanceLimit','productCampaignReportIds',discoveryCode+'\nreturn discoverCampaigns;');
async function verifyDiscovery(){
 const job={date_from:'2026-12-07',date_to:'2026-12-07'},calls=[];
 class Limit extends Error{}
 const api=async(_auth,path)=>{calls.push(path);if(path.includes('expense/json'))return Response.json({rows:[]});if(path.includes('product/json'))return Response.json({rows:[{campaignId:'12345'},{campaignId:'12346'}]});throw new Limit('HTTP 429');};
 assert.deepEqual(await discoveryFactory(api,Limit,productCampaignReportIds)('fixture',job,true),['12345','12346']);
 assert.equal(calls.length,2);assert.ok(!calls.some(path=>path.startsWith('/api/client/campaign?')));
 calls.length=0;
 await assert.rejects(discoveryFactory(api,Limit,productCampaignReportIds)('fixture',job,false),Limit);
 assert.ok(calls[1].startsWith('/api/client/campaign?'));
 const limited=async(_auth,path)=>{if(path.includes('expense/json'))return Response.json({rows:[]});throw new Limit('HTTP 429');};
 await assert.rejects(discoveryFactory(limited,Limit,productCampaignReportIds)('fixture',job,true),Limit);
 console.log('PASS Ozon dated campaign discovery: product report bypasses generic campaign list; manual and real quota unchanged');
}
verifyDiscovery().catch(error=>{console.error(error);process.exitCode=1;});


testProductCsvFallback();
function testProductCsvFallback(){
 assert.deepEqual(productCampaignReportIds('id;sku;expense\n12345;987654;12'),[]);
 assert.deepEqual(productCampaignReportIds('ID;Название кампании;Расход\n12345;CPC;10'),['12345']);
 const calls=[],job={date_from:'2026-12-07',date_to:'2026-12-07'};
 class Limit extends Error{}
 const api=async(_auth,path)=>{
  calls.push(path);
  if(path.includes('expense/json')||path.includes('product/json'))return Response.json({rows:[]});
  if(path.includes('statistics/campaign/product?'))return new Response('ID кампании;Название кампании;Расход\n12345;CPC;10');
  throw new Limit('HTTP 429');
 };
 discoveryFactory(api,Limit,productCampaignReportIds)('fixture',job,true).then(ids=>{
  assert.deepEqual(ids,['12345']);assert.equal(calls.length,3);assert.ok(!calls.some(path=>path.startsWith('/api/client/campaign?')));
  console.log('PASS Ozon documented CSV fallback, no SKU confusion');
 }).catch(error=>{console.error(error);process.exitCode=1;});
}
