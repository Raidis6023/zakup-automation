import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import * as recovery from '../lib/wb/advertising-recovery.mjs';
import * as retry from '../lib/wb/advertising-retry.mjs';
import * as diagnostics from '../infra/scheduler/diagnostics.mjs';

const from='2026-10-30', to='2026-11-26';
const start=Date.parse('2026-12-04T03:37:00Z');
const source=readFileSync(new URL('../app/api/agents/wb-finance-aux-sync/route.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source+'\nexport { executeAds };',{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;

function workerFixture(ids, replies, accountType=3, listingReply, metadataReply, charges=[]){
  let now=start;
  const records=new Map(), calls=[], snapshots=[];
  const db={from(table){
    let key;
    return {
      select(){return this},eq(_,value){key=value;return this},
      async maybeSingle(){return {data:records.get(key)??null,error:null}},
      gte(){return this},lte(){return this},order(){return this},
      async range(){return {data:[],error:null}},
      async upsert(value){
        if(table==='wb_sync_state')records.set(value.sync_key,{...records.get(value.sync_key),...value});
        if(table==='wb_finance_ad_snapshots')snapshots.push(...value);
        return {error:null};
      }
    };
  }};
  const fetch=async(input)=>{
    const url=new URL(input);
    if(url.pathname==='/adv/v1/promotion/count'&&listingReply)return listingReply();
    if(url.pathname==='/adv/v1/promotion/count')return Response.json({
      adverts:[{status:9,advert_list:ids.map(advertId=>({advertId}))}]
    });
    if(url.pathname==='/adv/v1/upd')return Response.json(charges);
    if(url.pathname==='/api/advert/v3/adverts'||url.pathname==='/api/advert/v2/adverts')return Response.json({adverts:metadataReply?.(url)??[]});
    assert.ok(['/adv/v3/fullstats','/api/advert/v4/fullstats'].includes(url.pathname));
    const requested=url.searchParams.get(url.pathname.includes('/v4/')?'advertIds':'ids').split(',').map(Number);
    calls.push({ids:requested,at:now,path:url.pathname});
    return replies(requested,calls.length);
  };
  class Clock extends Date{
    constructor(...args){super(...(args.length?args:[now]))}
    static now(){return now}
  }
  const token='header.'+Buffer.from(JSON.stringify({acc:accountType})).toString('base64url')+'.signature';
  const exports={};
  const imports=name=>{
    if(name==='node:crypto')return {createHash};
    if(name.endsWith('advertising-recovery.mjs'))return recovery;
    if(name.endsWith('advertising-retry.mjs'))return retry;
    if(name.endsWith('diagnostics.mjs'))return diagnostics;
    if(name.endsWith('supabase/admin'))return {createAdminClient:()=>db};
    if(name.endsWith('integrations/secrets'))return {getIntegrationSecret:async()=>token};
    return {};
  };
  const advance=(callback,ms)=>{now+=ms;queueMicrotask(callback)};
  new Function('exports','require','Date','fetch','setTimeout',compiled)(exports,imports,Clock,fetch,advance);
  return {records,calls,snapshots, advanceTo:time=>{now=time},
    run:(key='window',scheduled=true,seedKey,preferV4=false)=>exports.executeAds(from,to,now+155000,key,scheduled,seedKey,preferV4)};
}
const completed=ids=>Response.json(ids.map(advertId=>({advertId,sum:0,days:[]})));

test('legacy blank batch cools only its own IDs; another blank and a partial result do not starve successive batches',async()=>{
  const ids=Array.from({length:33},(_,i)=>i+1);
  const cooling=ids.filter(id=>id<=20&&id%2===0);
  const fresh=ids.filter(id=>!cooling.includes(id));
  const fixture=workerFixture(ids,(batch,call)=>{
    if(call===1)return new Response('',{status:200});
    if(call===2)return completed(batch.slice(1));
    return completed(batch);
  });
  const retryAt=new Date(start+3600000).toISOString();
  const legacy={stage:'partial',last_message:JSON.stringify({
    from,to,ids,next:ids.length,deferred:ids,empty_status:200,empty_campaign_ids:cooling,
    attempts:Object.fromEntries(ids.map(id=>[id,1])),retryAt
  })};
  fixture.records.set(recovery.RECENT_KEY,legacy);
  const result=await fixture.run('window',true,recovery.RECENT_KEY);
  assert.deepEqual(fixture.records.get(recovery.RECENT_KEY),legacy);
  assert.deepEqual(fixture.calls.map(c=>c.ids),[fresh.slice(0,10),fresh.slice(10,20),fresh.slice(20)]);
  assert.deepEqual(fixture.calls.map(c=>c.at-start),[0,21000,42000]);
  assert.equal(result.status,'waiting');
  const checkpoint=JSON.parse(fixture.records.get('window').last_message);
  const stillMissing=[...cooling,...fresh.slice(0,10),fresh[10]];
  assert.deepEqual(new Set(checkpoint.deferred),new Set(stillMissing));
  assert.equal(result.unconfirmed,stillMissing.length);
  assert.equal(checkpoint.retryAt,new Date(start+21000+900000).toISOString());
  assert.equal(fixture.snapshots.length,0);
  assert.equal((await fixture.run()).retryAt,checkpoint.retryAt);
  assert.equal(fixture.calls.length,3);
  fixture.advanceTo(Date.parse(checkpoint.retryAt));
  const afterPartialRetry=await fixture.run();
  assert.deepEqual(fixture.calls.at(-1).ids,[fresh[10]]);
  assert.equal(afterPartialRetry.unconfirmed,20);
  assert.equal(fixture.snapshots.length,0);
  fixture.advanceTo(start+3600000);
  for(let attempt=0;attempt<10&&!fixture.snapshots.length;attempt++)await fixture.run();
  assert.equal(fixture.records.get('window').stage,'complete');
  assert.equal(fixture.snapshots.length,28);
  assert.deepEqual(fixture.records.get(recovery.RECENT_KEY),legacy);
});

test('a blank campaign listing durably yields the scheduled span, preserving preexisting fullstats progress',async()=>{
  let listings=0;
  const fixture=workerFixture([1],completed,3,()=>{
    listings++;
    return new Response('',{status:200});
  });
  const legacy={stage:'partial',last_message:'{invalid JSON'};
  fixture.records.set(recovery.HISTORY_KEY,legacy);
  const first=await fixture.run('new',true,recovery.HISTORY_KEY);
  assert.equal(first.provider_path,'/adv/v1/promotion/count');
  assert.equal(fixture.records.get('new').next_allowed_at,first.retryAt);
  assert.deepEqual(fixture.records.get(recovery.HISTORY_KEY),legacy);
  assert.deepEqual(await fixture.run('new'),first);
  assert.equal(listings,1);
  const old={from,to,ids:[1],next:1,deferred:[1],retryAt:new Date(start+3600000).toISOString()};
  fixture.records.set('existing',{stage:'partial',last_message:JSON.stringify(old)});
  assert.equal((await fixture.run('existing')).provider_http_status,200);
  const checkpoint=JSON.parse(fixture.records.get('existing').last_message);
  assert.deepEqual(checkpoint.deferred,old.deferred);
  assert.equal(checkpoint.retryAt,old.retryAt);
  assert.equal(fixture.snapshots.length,0);
});

test('the manual refresh respects its original window pause and single deferred batch per call',async()=>{
  const ids=Array.from({length:24},(_,i)=>i+1);
  const fixture=workerFixture(ids,batch=>completed(batch));
  const baseline={from,to,ids,next:ids.length,deferred:ids,empty_status:200,empty_campaign_ids:[1,2],
    attempts:Object.fromEntries(ids.map(id=>[id,1]))};
  const retryAt=new Date(start+3600000).toISOString();
  fixture.records.set(recovery.RECENT_KEY,{stage:'partial',last_message:JSON.stringify({...baseline,retryAt})});
  assert.equal((await fixture.run(recovery.RECENT_KEY,false)).retryAt,retryAt);
  assert.equal(fixture.calls.length,0);
  fixture.records.set(recovery.RECENT_KEY,{stage:'partial',last_message:JSON.stringify(baseline)});
  const result=await fixture.run(recovery.RECENT_KEY,false);
  assert.equal(result.status,'waiting');
  assert.deepEqual(fixture.calls.map(c=>c.ids),[ids.slice(0,10)]);
  const saved=JSON.parse(fixture.records.get(recovery.RECENT_KEY).last_message);
  assert.equal(saved.retry_after_by_campaign,undefined);
  assert.deepEqual(saved.deferred,ids.slice(10));
});

test('a provider 429 reserves every window until the actual retry',async()=>{
  const fixture=workerFixture([1,2],()=>new Response('limited',{
    status:429,headers:{'X-Ratelimit-Retry':'800'}
  }));
  const limited=await fixture.run('old');
  assert.equal(limited.provider_http_status,429);
  const next=await fixture.run('new');
  assert.equal(next.diagnostic_code,'RATE_LIMIT');
  assert.equal(next.provider_http_status,429);
  assert.equal(next.retryAt,new Date(start+800000).toISOString());
  assert.equal(fixture.calls.length,1);
});

test('a plain Base token reserves one hour across windows, including short provider retries',async()=>{
  const ids=Array.from({length:52},(_,i)=>i+1);
  for(const reply of [completed,()=>new Response('',{status:429,headers:{'retry-after':'60'}})]){
    const fixture=workerFixture(ids,reply,1);
    const first=await fixture.run('old');
    const next=await fixture.run('new');
    assert.equal(first.retryAt,new Date(start+3600000).toISOString());
    assert.equal(next.retryAt,first.retryAt);
    assert.equal(next.provider_http_status,first.provider_http_status);
    assert.equal(fixture.calls.length,1);
  }
});


test('a legacy exhausted campaign uses flat statistics and preserves a missing ID',async()=>{
 const ids=[36817128,36817129];
 const fixture=workerFixture(ids,(batch,call)=>Response.json({rows:call===1?[{
  advertId:batch[0],nmId:234,date:to,placement:'search',conversionType:'direct',currency:'RUB',
  views:20,clicks:2,sum:12,orders:1,atbs:1,shks:1,sumPrice:100
 }]:[]}));
 fixture.records.set('window',{stage:'partial',last_message:JSON.stringify({
  from,to,ids,next:ids.length,deferred:ids,attempts:{[ids[0]]:3,[ids[1]]:3}
 })});
 const result=await fixture.run();
 assert.equal(fixture.calls[0].path,'/api/advert/v4/fullstats');
 assert.deepEqual(fixture.calls[0].ids,ids);
 assert.equal(result.unconfirmed,1);
 assert.equal(fixture.snapshots.length,0);
 const saved=JSON.parse(fixture.records.get('window').last_message);
 assert.deepEqual(saved.deferred,[ids[1]]);
 assert.equal(saved.stats[ids[0]],12);
 assert.ok(saved.retry_after_by_campaign[ids[1]]>=start+21600000);
});

test('flat stats do not double count direct costs and retain all three attribution types',()=>{
 const base={advertId:1,nmId:100,date:to,placement:'search',currency:'RUB',views:10,clicks:2,sum:20,orders:1,atbs:1,shks:1,sumPrice:100};
 const result=recovery.normalizeFlatStats({rows:[
  {...base,conversionType:'direct'},
  {...base,conversionType:'associated',orders:2,sumPrice:200},
  {...base,conversionType:'multicard',orders:3,sumPrice:300}
 ]},[1,2],from,to);
 assert.equal(result[0].sum,20);
 const items=result[0].days[0].apps[0].nms;
 assert.equal(items.reduce((s,x)=>s+x.orders,0),6);
 assert.equal(items.reduce((s,x)=>s+x.views,0),10);
 assert.deepEqual(recovery.missingCampaigns([1,2],result),[2]);
 assert.deepEqual(recovery.normalizeFlatStats({rows:[]},[1],from,to),[]);
 assert.throws(()=>recovery.normalizeFlatStats({rows:[{...base,conversionType:'direct',currency:'USD'}]},[1],from,to));
 assert.throws(()=>recovery.normalizeFlatStats({rows:[{...base,conversionType:'direct'},{...base,conversionType:'direct'}]},[1],from,to));
});

test('scheduler fresh date is prioritized without destroying an older cursor',()=>{
 const covered=new Set(),old={from:'2026-11-12',to:'2026-11-25',key:recovery.advertisingWindowKey('2026-11-12','2026-11-25'),stage:'partial',retryAt:new Date(start+3600000).toISOString()};
 const picked=recovery.chooseSchedulerAdvertisingWindow(from,to,covered,[old],start,true);
 assert.equal(picked.from,to);assert.equal(picked.to,to);
 assert.equal(old.to,'2026-11-25');
});

test('v4 request rejected by provider does not erase the unresolved campaign',async()=>{
 const ids=[36817128];
 const fixture=workerFixture(ids,(batch,call)=>call===1?new Response('unsupported',{status:400}):completed(batch));
 fixture.records.set('window',{stage:'partial',last_message:JSON.stringify({from,to,ids,next:ids.length,deferred:ids,attempts:{[ids[0]]:3}})});
 const first=await fixture.run();
 assert.equal(first.status,'waiting');assert.equal(first.unconfirmed,1);
 assert.equal(fixture.calls[0].path,'/api/advert/v4/fullstats');
 assert.equal(fixture.snapshots.length,0);
 fixture.advanceTo(Date.parse(first.retryAt)+1000);
 await fixture.run();
 assert.equal(fixture.calls[1].path,'/adv/v3/fullstats');
 assert.equal(fixture.records.get('window').stage,'complete');
});

test('v8 uses v4 for a fresh batch, then v3 only for unresolved campaigns',async()=>{
 const ids=[1001,1002],fixture=workerFixture(ids,(batch,call)=>call===1?Response.json({rows:[{
  advertId:1001,nmId:234,date:to,placement:'search',conversionType:'direct',currency:'RUB',
  views:20,clicks:2,sum:12,orders:1,atbs:1,shks:1,sumPrice:100
 }]}):completed(batch));
 const result=await fixture.run('v8',true,undefined,true);
 assert.equal(fixture.calls[0].path,'/api/advert/v4/fullstats');
 assert.equal(result.unconfirmed,1);
 const saved=JSON.parse(fixture.records.get('v8').last_message);
 assert.equal(saved.scope.confirmed,1);assert.equal(saved.scope.pending,1);
 assert.equal(fixture.snapshots.length,0);
 fixture.advanceTo(Date.parse(result.retryAt)+1000);
 await fixture.run('v8',true,undefined,true);
 assert.equal(fixture.calls[1].path,'/adv/v3/fullstats');
 assert.deepEqual(fixture.calls[1].ids,[1002]);
 assert.equal(fixture.records.get('v8').stage,'complete');
});
test('v2 metadata maps id but does not invent an ended timestamp',()=>{
 const rows=recovery.normalizeCampaignMetadata({adverts:[{id:1001,status:7,timestamps:{created:'2025-01-01T10:00:00Z',updated:'2025-02-01T10:00:00Z'}}]},[1001],2);
 assert.equal(rows[0].advertId,1001);assert.equal(rows[0].timestamps.ended,null);
 assert.deepEqual(recovery.activityEvidence([1001],rows,{charges:{}},from,to).outside,[]);
});


test('v8 prefilters terminal campaigns across all pending and cooling batches, preserving billed and confirmed IDs',async()=>{
 const ids=Array.from({length:105},(_,i)=>i+1000);
 const archived=ids.slice(0,100),billed=ids[0],verified=ids[1],unknown=ids.at(-1);
 const metaCalls=[];
 const fixture=workerFixture(ids,batch=>Response.json({rows:[]}),3,undefined,url=>{
  const batch=url.searchParams.get(url.pathname.includes('/v3/')?'advertIds':'ids').split(',').map(Number);
  metaCalls.push(batch);
  return batch.filter(id=>archived.includes(id)).map(id=>({advertId:id,status:7,timestamps:{created:'2025-01-01T10:00:00Z',ended:'2025-02-01T10:00:00Z'}}));
 },[{updNum:10,advertId:billed,updSum:50,updTime:to+'T13:00:00+03:00'}]);
 fixture.records.set('v8',{stage:'partial',last_message:JSON.stringify({from,to,ids,next:ids.length,deferred:ids.filter(id=>id!==verified),stats:{[verified]:15},retry_after_by_campaign:Object.fromEntries(ids.filter(id=>id!==billed&&id!==unknown).map(id=>[id,start+3600000]))})});
 await fixture.run('v8',true,undefined,true);
 const cp=JSON.parse(fixture.records.get('v8').last_message);
 assert.equal(cp.excluded.length,98);
 assert.ok(!cp.excluded.includes(billed)&&!cp.excluded.includes(verified));
 assert.equal(cp.stats[verified],15);
 assert.ok(cp.deferred.includes(unknown)&&cp.deferred.includes(billed));
 assert.equal(cp.billing_scope.charged_campaigns,1);
 assert.equal(cp.billing_scope.charged_pending,1);
 assert.equal(cp.billing_scope.charged_pending_rub,50);
 assert.deepEqual(cp.billing_scope.charged_pending_ids,[billed]);
 assert.ok(fixture.calls.every(x=>x.ids.every(id=>!cp.excluded.includes(id))));
 assert.ok(metaCalls.flat().includes(archived[98]),'scan reaches cooled archived IDs before statistics');
 assert.equal(fixture.snapshots.length,0);
});


test('v8 empty v4 promptly tries only unresolved IDs on v3, respecting the shared rate limit',async()=>{
 const ids=[1001,1002],fixture=workerFixture(ids,(batch,call)=>call===1?new Response('',{status:200}):completed(batch));
 const first=await fixture.run('fast-v8',true,undefined,true);
 assert.equal(first.status,'waiting');assert.equal(first.retryAt,new Date(fixture.calls[0].at+60000).toISOString());
 assert.equal(fixture.calls.length,1);assert.equal(fixture.snapshots.length,0);
 fixture.advanceTo(Date.parse(first.retryAt));
 const second=await fixture.run('fast-v8',true,undefined,true);
 assert.equal(fixture.calls[1].path,'/adv/v3/fullstats');assert.deepEqual(fixture.calls[1].ids,ids);
 assert.ok(fixture.calls[1].at-fixture.calls[0].at>=21000);
 assert.equal(second.status,'complete');assert.equal(fixture.snapshots.length,28);
});
test('v8 persistent missing campaigns use bounded individual recovery, not false zero',async()=>{
 assert.equal(retry.v8CampaignRetryDelay(1,'v4'),60000);
 assert.equal(retry.v8CampaignRetryDelay(2,'v3'),300000);
 assert.equal(retry.v8CampaignRetryDelay(10,'v3'),3600000);
 assert.deepEqual(retry.primaryAdvertisingBatch([1,2],{1:3,2:3},{},{1:'v4',2:'v4'}),{batch:[1],v4:false});
 const fixture=workerFixture([1001],()=>Response.json({rows:[]}));
 const result=await fixture.run('empty-v8',true,undefined,true);
 assert.equal(result.unconfirmed,1);assert.equal(fixture.snapshots.length,0);
});


test('v8 does not shorten a shared 429 deadline when falling back or selecting another window',async()=>{
 const ids=[1001,1002],fixture=workerFixture(ids,()=>new Response('limited',{status:429,headers:{'X-Ratelimit-Retry':'800'}}));
 const result=await fixture.run('v8-quota',true,undefined,true);
 assert.equal(result.diagnostic_code,'RATE_LIMIT');
 assert.equal(result.provider_http_status,429);
 assert.equal(result.retryAt,new Date(fixture.calls[0].at+800000).toISOString());
 const next=await fixture.run('v8-other',true,undefined,true);
 assert.equal(next.diagnostic_code,'RATE_LIMIT');
 assert.equal(next.retryAt,result.retryAt);assert.equal(fixture.calls.length,1);
});
test('independent WB window receives a v8 turn while another campaign waits; provider quota remains global',()=>{
 const selected={key:recovery.advertisingWindowKey(to,to),from:to,to};
 const waiting={retryAt:new Date(start+3600000).toISOString(),diagnostic_code:'WB_EMPTY_RESPONSE'};
 const covered=new Set();
 const retryAt=recovery.advertisingRouteRetryAt(selected,waiting,from,to,covered,[],start,true,60000);
 assert.equal(Date.parse(retryAt),start+60000);
 assert.equal(recovery.advertisingRouteRetryAt(selected,{...waiting,diagnostic_code:'RATE_LIMIT',provider_http_status:429},from,to,covered,[],start,true,60000),waiting.retryAt);
});


test('v8 prioritizes active, billed and recent campaigns without treating the inactive remainder as zero',async()=>{
 const ids=Array.from({length:580},(_,i)=>1000+i);
 const active=ids.slice(0,3),billed=ids.slice(10,22),recent=ids[40];
 const listing=()=>Response.json({adverts:[
  {status:9,advert_list:active.map(advertId=>({advertId}))},
  {status:11,advert_list:ids.slice(3).map(advertId=>({advertId,changeTime:advertId===recent?to+'T12:00:00+03:00':'2025-01-01T00:00:00Z'}))}
 ]});
 const charges=billed.map((advertId,i)=>({updNum:i+1,advertId,updSum:100,updTime:to+'T13:00:00+03:00'}));
 const fixture=workerFixture(ids,(batch,call)=>call===1?Response.json({rows:batch.map(advertId=>({advertId,nmId:100,date:to,placement:'search',conversionType:'direct',currency:'RUB',views:20,clicks:2,sum:12,orders:1,atbs:1,shks:1,sumPrice:100}))}):new Response('',{status:200}),3,listing,undefined,charges);
 const first=await fixture.run('focused-v8',true,undefined,true);
 assert.deepEqual(new Set(fixture.calls[0].ids),new Set([...active,...billed,recent]));
 assert.equal(fixture.calls.length,2,'only one low priority batch after the priority batch');
 assert.equal(first.priority_pending,0);assert.equal(first.background_pending,564);
 assert.equal(first.billing_ledger_verified,true);assert.equal(first.billed_campaigns,12);assert.equal(first.billed_confirmed,12);
 assert.equal(fixture.snapshots.length,0,'financial scope is not full advertising coverage');
 const saved=JSON.parse(fixture.records.get('focused-v8').last_message);
 assert.equal(saved.deferred.length,564);assert.equal(saved.priority_scope.billed_pending,0);
 assert.ok(saved.background_next_at>=fixture.calls[1].at+900000);
 fixture.advanceTo(Date.parse(first.retryAt)-1);
 await fixture.run('focused-v8',true,undefined,true);
 assert.equal(fixture.calls.length,2,'persisted background deadline survives the next call');
});
test('WB priority selection never infers inactivity from missing charges and preserves pending IDs',()=>{
 const groups=[{status:9,advert_list:[{advertId:1}]},{status:11,advert_list:[{advertId:2},{advertId:3,changeTime:to+'T10:00:00Z'},{advertId:4},{advertId:5}]}];
 const priority=recovery.advertisingPriorityIds(groups,{charges:{2:{events:1}}},[4],from);
 assert.deepEqual(new Set(priority),new Set([1,2,3,4]));
 assert.deepEqual(recovery.splitAdvertisingPending([1,2,3,4,5],2,[2],[],priority),{priority:[3,4,2],background:[5]});
 assert.equal(recovery.focusedAdvertisingRetry({priority:[2],background:[5]},{2:start+300000},start+900000,start),new Date(start+300000).toISOString());
 assert.equal(recovery.focusedAdvertisingRetry({priority:[],background:[5]},{5:start+60000},start+900000,start),new Date(start+900000).toISOString());
});

test('undated WB charges keep useful evidence without certifying the day',async()=>{
 const ids=Array.from({length:592},(_,i)=>1000+i);
 const rows=[
  {updNum:0,advertId:ids[0],updSum:24,updTime:to+'T12:00:00+03:00'},
  {updNum:0,advertId:ids[1],updSum:107,updTime:null}
 ];
 const parsed=recovery.inspectAdvertisingCharges(rows,from,to);
 assert.equal(parsed.ledger,null);assert.equal(parsed.diagnostic.accepted_total,24);
 assert.deepEqual(parsed.hints,ids.slice(0,2));
 assert.equal(parsed.diagnostic.reasons.MISSING_TIME,1);
 assert.equal(recovery.readAdvertisingCharges([rows[0],rows[0]],from,to),null);
 const fixture=workerFixture(ids,()=>new Response('',{status:200}),3,undefined,undefined,rows);
 const known=ids.slice(0,29),pending=ids.slice(29);
 fixture.records.set('stalled',{stage:'partial',last_message:JSON.stringify({
  from,to,ids,next:ids.length,deferred:pending,stats:Object.fromEntries(known.map(id=>[id,1])),
  attempts:Object.fromEntries(pending.map(id=>[id,5])),rows_saved:79
 })});
 const r=await fixture.run('stalled',true,undefined,true);
 assert.equal(r.billing_ledger_verified,false);assert.equal(r.priority_pending,0);
 assert.equal(r.background_pending,563);assert.equal(r.rows_saved,79);
 assert.equal(r.confirmed_campaigns,29);assert.equal(fixture.calls.length,1);
 assert.equal(fixture.snapshots.length,0);
 const info=diagnostics.diagnosticFacts({advertising:r}).context;
 assert.equal(info.ledger_check.reason,'MISSING_TIME');assert.equal(info.ledger_check.accepted,1);
 assert.equal(info.ledger_check.rejected,1);assert.equal(info.ledger_check.http,200);
});
test('daily recovery splits incomplete historical spans and observes the current window deadline',()=>{
 const active=[{key:recovery.advertisingWindowKey(from,to),stage:'partial',from,to},
  {key:recovery.advertisingWindowKey(to,to),stage:'partial',from:to,to,retryAt:new Date(start+3600000).toISOString()}];
 const picked=recovery.chooseSchedulerAdvertisingWindow(from,to,new Set(),active,start,true,true);
 assert.equal(picked.from,'2026-11-25');assert.equal(picked.to,picked.from);
 assert.equal(recovery.chooseSchedulerAdvertisingWindow(from,to,new Set(),active,start+3600001,true,true).from,to);
});
