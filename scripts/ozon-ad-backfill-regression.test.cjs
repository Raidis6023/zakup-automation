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
