import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import * as recovery from '../lib/wb/advertising-recovery.mjs';
import * as history from '../lib/wb/advertising-history.mjs';
import * as retry from '../lib/wb/advertising-retry.mjs';
import * as diagnostics from '../infra/scheduler/diagnostics.mjs';

const from='2026-10-30', to='2026-11-26';
const start=Date.parse('2026-12-04T03:37:00Z');
const source=readFileSync(new URL('../app/api/agents/wb-finance-aux-sync/route.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source+'\nexport { executeAds, syncAds };',{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;

function workerFixture(ids, replies, accountType=3, listingReply, metadataReply, charges=[]){
  let now=start;
  const records=new Map(), calls=[], snapshots=[],sku=[],ledgers=[];
  const recalculated=[];
  const db={
    async rpc(name,{p_changes}){
      assert.equal(name,"wb_save_ad_history");
      const stamp=new Date(now).toISOString();
      for(const ch of p_changes){
        assert.equal(records.get(ch.key).updated_at,ch.updatedAt);
        records.set(ch.key,{...records.get(ch.key),last_message:JSON.stringify(ch.progress),updated_at:stamp});
        sku.push(...ch.rows.map(r=>({...r,snapshot_day:ch.progress.from})));
      }
      return {data:stamp};
    },
    from(table){
    let key;
    const tests=[];
    const rows=()=> (table==="wb_finance_ad_daily"?sku:table==="wb_finance_ad_snapshots"?snapshots:
      [...records].map(([sync_key,row])=>({...row,sync_key}))).filter(row=>tests.every(test=>test(row)));
    return {
      select(){return this},eq(field,value){if(field==="sync_key")key=value;tests.push(r=>r[field]===value);return this},
      in(field,values){tests.push(r=>values.includes(r[field]));return this},
      get data(){return rows()},
      async maybeSingle(){return {data:records.get(key)??null,error:null}},
      gte(field,a){tests.push(r=>r[field]>=a);return this},lte(field,a){tests.push(r=>r[field]<=a);return this},
      lt(field,a){tests.push(r=>r[field]<a);return this},order(){return this},
      async range(a,b){return {data:rows().slice(a,b+1),error:null}},
      async upsert(value){
        if(table==='wb_sync_state')records.set(value.sync_key,{...records.get(value.sync_key),...value});
        if(table==='wb_finance_ad_snapshots')snapshots.push(...value);
        if(table==='wb_finance_ad_daily')for(const r of value){
          const old=sku.find(s=>s.snapshot_day===r.snapshot_day&&s.campaign_id===r.campaign_id&&s.nm_id===r.nm_id);
          if(old)Object.assign(old,r);else sku.push(r);
        }
        if(table==='wb_ad_ledger_exports')ledgers.push(value);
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
    if(url.pathname==='/adv/v1/upd')return typeof charges==='function'?charges(url):Response.json(charges);
    if(url.pathname==='/api/advert/v3/adverts'||url.pathname==='/api/advert/v2/adverts')return Response.json({adverts:metadataReply?.(url)??[]});
    assert.ok(['/adv/v3/fullstats','/api/advert/v4/fullstats'].includes(url.pathname));
    const requested=url.searchParams.get(url.pathname.includes('/v4/')?'advertIds':'ids').split(',').map(Number);
    calls.push({ids:requested,at:now,path:url.pathname});
    return replies(requested,calls.length,url);
  };
  class Clock extends Date{
    constructor(...args){super(...(args.length?args:[now]))}
    static now(){return now}
  }
  const token='header.'+Buffer.from(JSON.stringify({acc:accountType})).toString('base64url')+'.signature';
  const exports={};
  const imports=name=>{
    if(name==='node:crypto')return {createHash};
    if(name.endsWith("operation-guard"))return {exclusiveOperation:(_,run)=>run()};
    if(name.endsWith('advertising-history.mjs'))return history;
    if(name.endsWith('advertising-recovery.mjs'))return recovery;
    if(name.endsWith('advertising-retry.mjs'))return retry;
    if(name.endsWith('diagnostics.mjs'))return diagnostics;
    if(name.endsWith("invoice-versions"))return {reconcileInvoices:async(client,from,to)=>{
      if(client===db&&snapshots.some(row=>row.snapshot_day===to))recalculated.push([from,to]);
    }};
    if(name.endsWith('supabase/admin'))return {createAdminClient:()=>db};
    if(name.endsWith('integrations/secrets'))return {getIntegrationSecret:async()=>token};
    return {};
  };
  const advance=(callback,ms)=>{now+=ms;queueMicrotask(callback)};
  new Function('exports','require','Date','fetch','setTimeout',compiled)(exports,imports,Clock,fetch,advance);
  return {records,calls,recalculated,snapshots,sku,ledgers,advanceTo:time=>{now=time},
    schedule:()=>exports.syncAds(from,to,now+155000,true,true,true),
    run:(key='window',scheduled=true,seedKey,preferV4=false,since=from,ledgerOnly=false)=>exports.executeAds(since,to,now+155000,key,scheduled,seedKey,preferV4,ledgerOnly)};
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

test('WB verifies adjacent day exports by document identity when posted dates overlap',async()=>{
 const prev='2026-11-25';
 const previous=[
  {updNum:90,advertId:10,updTime:prev+'T08:00:00+03:00',updSum:50},
  {updNum:91,advertId:10,updTime:to+'T00:01:00+03:00',updSum:9},
 ];
 const exact=[...wbExact.slice(0,2),{...wbExact[2],updTime:'2026-11-27T00:03:00+03:00'}];
 const both=[...previous,...exact].toReversed();
 assert.equal(recovery.reconcileAdvertisingDay(exact,both,to),null);
 const verified=recovery.reconcileAdvertisingBoundary(exact,both,previous,to);
 assert.equal(verified.ledger.total,370);
 assert.equal(verified.ledger.events,2);
 assert.equal(verified.diagnostic.previous_posted_today,1);
 assert.equal(verified.diagnostic.outside_total,900);
 assert.equal(verified.diagnostic.previous_received,2);
 assert.equal(verified.diagnostic.overlap_received,5);
 const calls=[];
 const f=workerFixture([10,11,12],()=>assert.fail('No fullstats while cooling down'),3,undefined,undefined,url=>{
  calls.push(url.search);
  return Response.json([exact,both,previous][calls.length-1]);
 });
 f.records.set('daily',{stage:'partial',last_message:JSON.stringify({from:to,to,ids:[10,11,12],next:3,
  stats:{10:250,11:120},deferred:[12],excluded:[],rows_saved:79,attempts:{12:5},
  retry_after_by_campaign:{12:start+3600000},ledger_check:{reason:'DAY_MISMATCH'}})});
 const r=await f.run('daily',true,undefined,true,to);
 assert.deepEqual(calls,['?from='+to+'&to='+to,'?from='+prev+'&to='+to,'?from='+prev+'&to='+prev]);
 const cp=JSON.parse(f.records.get("daily").last_message);
 assert.equal(r.billing_ledger_verified,true);
 assert.equal(cp.ledger_check.reason,"MATCHED_BOUNDARY");
 assert.deepEqual(f.ledgers.map(r=>r.documents),[exact,both,previous]);
 assert.equal(new Set(f.ledgers.map(r=>r.digest)).size,3);
 assert.equal(cp.ledger.total,370);
 assert.equal(cp.priority_scope.billed_confirmed,2);
 assert.equal(recovery.dailyAdvertisingBillingEvidence(cp,to,start+5000).state,'billing_verified');
 assert.equal(f.snapshots.length,0);
 const audit=diagnostics.diagnosticFacts({advertising:r}).context.ledger_check;
 assert.equal(audit.reason,"MATCHED_BOUNDARY");
 assert.equal(audit.later,1);assert.equal(audit.previous_posted_today,1);
 assert.equal(audit.outside_total,900);
});
test('WB never certifies matching totals with changed documents, duplicates, missing or invalid rows',()=>{
 const extra={updNum:53,advertId:10,updTime:to+'T01:00:00+03:00',updSum:2};
 const both=[extra,...wbExact];
 const badId=both.map((r,i)=>i===1?{...r,updNum:33}:r);
 const mismatch=recovery.reconcileAdvertisingBoundary(wbExact,badId,[extra],to);
 assert.equal(mismatch.ledger,null);
 assert.equal(mismatch.diagnostic.missing_documents,1);
 assert.equal(mismatch.diagnostic.extra_documents,1);
 for(const [combined,previous] of [
   [both,[]],[both.slice(1),[extra]],[[...both,both[2]],[extra]],
   [both,[...wbExact,extra]],[both,[{...extra,updTime:null}]],
   [both,[{...extra,updTime:'0001-01-01T00:00:00Z'}]],[null,[]],[both,null]
 ]){
  assert.equal(recovery.reconcileAdvertisingBoundary(wbExact,combined,previous,to)?.ledger??null,null);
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

const wbExact=[
 {updNum:50,advertId:10,updTime:to+'T10:00:00+03:00',updSum:250},
 {updNum:51,advertId:11,updTime:to+'T13:00:00+03:00',updSum:120},
 {updNum:52,advertId:12,updTime:'2026-11-25T23:59:00+03:00',updSum:900}
];
const wbOverlap=[{updNum:53,advertId:10,updTime:'2026-11-25T12:00:00+03:00',updSum:500},...wbExact.toReversed()];
test('WB reconciles exact documents inside two windows without carrying charges across dates',()=>{
 const checked=recovery.reconcileAdvertisingDay(wbExact,wbOverlap,to);
 assert.equal(checked.ledger.total,370);
 assert.equal(checked.ledger.events,2);
 assert.equal(checked.diagnostic.outside,1);
 assert.deepEqual(checked.hints,[10,11]);
 assert.equal(checked.ledger.charges[12],undefined);
 const other=(extra)=>[...wbOverlap.slice(0,-1),{...wbExact[0],...extra}];
 for(const bad of [null,[],wbOverlap.slice(1,-1),[...wbOverlap,wbExact[0]],
    other({updTime:null}),other({updNum:65}),other({updSum:250.01}),other({advertId:12}),
    other({updTime:to+'T11:00:00+03:00'})]){
  assert.equal(recovery.reconcileAdvertisingDay(wbExact,bad,to),null);
 }
 assert.equal(recovery.reconcileAdvertisingDay([...wbExact,{...wbExact[0],updTime:null}],wbOverlap,to),null);
});
test('WB daily reconciliation saves verified charges independently of a campaign cooldown and never fakes SKU coverage',async()=>{
 const calls=[];
 const worker=workerFixture([10,11,12],()=>assert.fail('Fullstats must wait'),3,undefined,undefined,url=>{
  calls.push(url.search);return Response.json(calls.length===1?wbExact:wbOverlap);
 });
 const future=start+3600000;
 const fresh={from:to,to,ids:[10,11,12],next:3,stats:{10:250,11:120},rows_saved:79,
  deferred:[12],excluded:[],retry_after_by_campaign:{12:future},attempts:{12:4}};
 worker.records.set('daily',{stage:'partial',last_message:JSON.stringify(fresh)});
 const r=await worker.run('daily',true,undefined,true,to);
 const cp=JSON.parse(worker.records.get("daily").last_message);
 assert.equal(calls.length,2);
 assert.deepEqual(calls,['?from='+to+'&to='+to,'?from=2026-11-25&to='+to]);
 assert.equal(r.billing_ledger_verified,true);
 assert.equal(cp.ledger_check.reason,'MATCHED_DAY');
 assert.equal(cp.ledger.total,370);
 assert.equal(cp.priority_scope.billed_confirmed,2);
 assert.equal(cp.retry_after_by_campaign[12],future);
 assert.equal(cp.rows_saved,79);
 assert.equal(recovery.dailyAdvertisingBillingEvidence(cp,to,start+3000).state,'billing_verified');
 assert.equal(worker.snapshots.length,0);
});
test('WB ledger and campaign retry timers stay independent, provider limits still win',()=>{
 const t='2026-12-03';
 const record=(day,fields={})=>({sync_key:recovery.advertisingWindowKey(day,day),stage:'partial',
  last_message:JSON.stringify({from:day,to:day,ids:[1],retryAt:new Date(start+3600000).toISOString(),...fields})});
 const run=fields=>recovery.dueBillingDay([record(t,fields),record("2026-12-02")],t,new Set(),start);
 assert.equal(run({}).from,t);
 assert.equal(run({ledger_retry:start+300000}).from,'2026-12-02');
 assert.equal(run({limit_status:429}).from,'2026-12-02');
 assert.equal(run({ledger:{},ledger_at:new Date(start-60000).toISOString()}).from,'2026-12-02');
 assert.equal(recovery.dueBillingDay([record(t)],t,new Set([t]),start),null);
});
test('WB does not confirm a conflicting overlap or spend the shared ledger quota after HTTP 429',async()=>{
 for(const mode of ['conflict','limited']){
  let calls=0;
  const worker=workerFixture([10,11,12],()=>assert.fail('campaigns cooling down'),3,undefined,undefined,()=>{
   if(++calls===1)return Response.json(wbExact);
   return mode==='limited'?new Response('',{status:429,headers:{'Retry-After':'1200'}}):Response.json(wbOverlap.slice(0,-1));
  });
  const cp={from:to,to,ids:[10,11,12],next:3,stats:{10:250,11:120},rows_saved:79,deferred:[12],excluded:[],
   ledger:recovery.readAdvertisingCharges(wbExact.slice(0,2),to,to),ledger_at:new Date(start-55*60000).toISOString(),retry_after_by_campaign:{12:start+3600000}};
  worker.records.set('daily',{stage:'partial',last_message:JSON.stringify(cp)});
  await worker.run('daily',true,undefined,true,to);
  const saved=JSON.parse(worker.records.get('daily').last_message);
  assert.equal(saved.ledger,null);
  assert.equal(saved.rows_saved,79);
  assert.equal(recovery.dailyAdvertisingBillingEvidence(saved,to,start+3000),null);
  assert.equal(saved.ledger_check.reason,mode==='limited'?'HTTP':'DAY_MISMATCH');
  if(mode==='limited')assert.ok(Date.parse(worker.records.get('wb_ad_ledger_rate').next_allowed_at)>=start+1200000);
 }
});
test('a previous unmatched day can be reviewed without sending or consuming fullstats requests',async()=>{
 const checked=start-4*60000,until=checked+10*60000;
 const meta={reason:'DAY_MISMATCH',http:200,at:new Date(checked).toISOString()};
 const slot=ledger_check=>recovery.ledgerRetryTime({ledger_check,ledger_retry:until});
 assert.ok(slot(meta)<start);
 assert.equal(slot({...meta,previous_received:10}),until);
 assert.equal(slot({...meta,http:429}),until);
 assert.equal(slot({...meta,reason:'HTTP'}),until);
 const f=workerFixture([10,11,12],()=>assert.fail('ledger only'),3,undefined,undefined,[wbExact[0]]);
 f.records.set('daily',{stage:'partial',last_message:JSON.stringify({from:to,to,ids:[10,11,12],next:3,ledger_check:meta,ledger_retry:until,
  stats:{10:250},deferred:[11,12],excluded:[],rows_saved:2,attempts:{11:2},retry_after_by_campaign:{11:start+3600000}})});
 await f.run('daily',true,undefined,true,to,true);
 const cp=JSON.parse(f.records.get('daily').last_message);
 assert.equal(cp.ledger.total,250);assert.equal(cp.retry_after_by_campaign[11],start+3600000);
 assert.deepEqual(cp.deferred,[11,12]);assert.equal(cp.rows_saved,2);
 assert.equal(f.calls.length,0);assert.equal(f.snapshots.length,0);
});

test('scheduled route closes all 28 days only after independent persisted SKU and ledger checks',async()=>{
 const dates=Array.from({length:28},(_,i)=>new Date(Date.parse(from)+86400000*i).toISOString().slice(0,10));
 const key=d=>recovery.advertisingWindowKey(d,d);
 const f=workerFixture([123],(_,call)=>Response.json({rows:(call===1?dates:[from]).map(date=>({advertId:123,nmId:456,date,
  placement:'search',conversionType:'direct',currency:'RUB',sum:18,views:100,clicks:3,orders:1,
  atbs:1,shks:1,sumPrice:90}))}));
 for(const d of dates){
  const ledger={events:1,total:18,charges:{123:{events:1,amount:18}}};
  f.records.set(key(d),{stage:'partial',updated_at:new Date(start).toISOString(),
    last_message:JSON.stringify({from:d,to:d,ids:[123],stats:{},next:1,deferred:[123],excluded:[],
      ledger_at:new Date(start).toISOString(),ledger,rows_saved:0})});
 }
 const response=await f.schedule();
 assert.equal(response.history_confirmed,28,JSON.stringify(response));
 assert.equal(f.sku.length,28);assert.equal(f.snapshots.length,0);
 assert.equal(f.calls.length,1);
 // A missing stored SKU must quarantine its day even if the checkpoint says OK.
 const lost=f.sku.find(s=>s.snapshot_day===from);
 lost.spend=0;
 for(let i=0;i<28;i++)await f.schedule();
 assert.equal(f.snapshots.length,27);
  assert.equal(f.recalculated.length,27);
  assert.ok(!f.recalculated.some(([day])=>day===from));
 assert.equal(f.records.get(key(from)).stage,'partial');
 assert.equal(JSON.parse(f.records.get(key(from)).last_message).missing_reason,'SKU_RECONCILIATION');
 assert.equal(f.calls.length,1);
 f.advanceTo(start+61000);
 await f.schedule();
 assert.equal(new Set(f.snapshots.map(s=>s.snapshot_day)).size,28);
  assert.deepEqual(f.recalculated.map(([day])=>day).sort(),dates);
 assert.equal(f.calls.length,2);
 assert.equal(lost.spend,18);
 assert.equal(f.sku.length,28);
});

test('repair 25/28 billed days to 28/28 during background cooldown, never invent full statistics',async()=>{
 const dates=Array.from({length:28},(_,i)=>new Date(Date.parse(from)+86400000*i).toISOString().slice(0,10));
 const key=d=>recovery.advertisingWindowKey(d,d);
 const gaps=dates.slice(9,12);
 const f=workerFixture([123,124],(ids,call)=>Response.json({rows:[{advertId:123,nmId:456,date:gaps[call-1],
  placement:'search',conversionType:'direct',currency:'RUB',sum:18,views:100,clicks:3,orders:1,atbs:1,shks:1,sumPrice:90}]}));
 const stamp=new Date(start).toISOString(),cool=start+6*3600000;
 for(const d of dates){
  const ledger={events:1,total:18,charges:{123:{events:1,amount:18}}};
  f.records.set(key(d),{stage:'partial',updated_at:stamp,last_message:JSON.stringify({
   from:d,to:d,ids:[123,124],stats:{123:18},next:2,deferred:[124],excluded:[],ledger_at:stamp,ledger,
   ledger_check:{at:stamp,reason:"OK",accepted:1,rejected:0},rows_saved:1,
   billing_scope:recovery.advertisingBillingScope(ledger,{123:18},[123,124],[124],[],2),
   attempts:{124:8},retry_after_by_campaign:{124:cool},retryAt:new Date(cool).toISOString()
  })});
  f.sku.push({snapshot_day:d,campaign_id:123,nm_id:456,spend:gaps.includes(d)?16:18});
 }
 const count=()=>recovery.billedSkuDays(dates,dates.map(d=>({...f.records.get(key(d)),sync_key:key(d)})),f.sku,start+600000).size;
 assert.equal(count(),25);
 for(let i=0;i<3;i++){
  f.advanceTo(start+i*60000);
  const result=await f.schedule();
  assert.equal(count(),26+i,JSON.stringify(result));
  assert.deepEqual(f.calls[i].ids,[123]);
  const state=JSON.parse(f.records.get(key(gaps[i])).last_message);
  assert.deepEqual(state.deferred,[124]);assert.equal(state.retry_after_by_campaign[124],cool);
 }
 assert.equal(f.snapshots.length,0);
});

test('28 daily checkpoints retire stale pauses during cooldown without inventing statistics',async()=>{
 const dates=Array.from({length:28},(_,i)=>new Date(Date.parse(from)+86400000*i).toISOString().slice(0,10));
 const paused=Array.from({length:365},(_,i)=>200+i),ids=[123,124,...paused];
 const old='2026-08-01T10:00:00Z',stamp=new Date(start).toISOString(),cool=start+6*3600000;
 const key=d=>recovery.advertisingWindowKey(d,d);
 const f=workerFixture(ids,()=>Response.json({rows:[]}),3,()=>Response.json({adverts:[
  {status:9,advert_list:[{advertId:123},{advertId:124}]},
  {status:11,advert_list:paused.map(advertId=>({advertId,changeTime:old}))}
 ]}),url=>url.searchParams.get('advertIds').split(',').map(id=>({advertId:Number(id),status:11,
  timestamps:{created:'2026-01-01T00:00:00Z',updated:old}})));
 for(const d of dates){
  const ledger={events:1,total:18,charges:{123:{events:1,amount:18}}};
  f.records.set(key(d),{stage:'partial',updated_at:stamp,last_message:JSON.stringify({
   from:d,to:d,ids,stats:{123:18,124:0},next:ids.length,deferred:paused,excluded:[],ledger_at:stamp,ledger,
   ledger_check:{at:stamp,reason:"OK",accepted:1,rejected:0},rows_saved:2,
   billing_scope:recovery.advertisingBillingScope(ledger,{123:18,124:0},ids,paused,[],ids.length),
   retry_after_by_campaign:Object.fromEntries(paused.map(id=>[id,cool])),retryAt:new Date(cool).toISOString()
  })});
  f.sku.push({snapshot_day:d,campaign_id:123,nm_id:456,spend:18},{snapshot_day:d,campaign_id:124,nm_id:457,spend:0,orders:1});
 }
 for(let i=0;i<28;i++){
  f.advanceTo(start+i*60000);
  const result=await f.schedule();
  assert.equal(f.snapshots.length,i+1,JSON.stringify(result).slice(0,450));
 }
 for(const d of dates){
  const state=JSON.parse(f.records.get(key(d)).last_message);
  assert.deepEqual(state.scope,{requested:367,confirmed:2,excluded:365,pending:0});
  assert.deepEqual(state.stats,{123:18,124:0});
 }
 assert.equal(f.calls.length,0);
 assert.equal(f.sku.length,56);
});

test('inactive scope needs both clocks, matching statuses and no contrary activity',()=>{
 const old='2026-08-01T10:00:00Z',recent='2026-10-23T10:00:00Z';
 const list=(changeTime=old,status=11)=>[{status,advert_list:[{advertId:123,changeTime}]}];
 const details=(updated=old,started=null)=>[{advertId:123,source:3,status:11,timestamps:{created:'2026-01-01T00:00:00Z',updated,started}}];
 const check=(groups=list(),meta=details(),charges={},saved=[])=>recovery.inactiveAdvertisingIds([123],groups,meta,from,{charges},new Set(saved));
 assert.deepEqual(check(),[123]);
 for(const result of [check(list(recent)),check(list(old,9)),check([...list(),...list()]),check([],[]),
  check(list(),details(recent)),check(list(),details(null)),check(list(),details(old,recent)),
  check(list(),details(),{123:{events:1,amount:0}}),check(list(),details(),{},[123])])assert.deepEqual(result,[]);
});

test('scheduler verifies 28 stalled dates with a sparse campaign report and preserves paid rows',async()=>{
 const dates=Array.from({length:28},(_,i)=>new Date(Date.parse(from)+86400000*i).toISOString().slice(0,10));
 const key=d=>recovery.advertisingWindowKey(d,d);
 const stamp=new Date(start).toISOString(),cool=start+6*3600000;
 const pending=Array.from({length:15},(_,i)=>200+i),ids=[123,...pending];
 const m={sum:0,views:0,clicks:0,orders:1,shks:1,atbs:1,canceled:0,sum_price:100};
 const f=workerFixture(ids,batch=>Response.json(batch.map(advertId=>({advertId,...m,
  days:[{date:from,...m,apps:[{appType:1,nms:[{nmId:567,...m}]}]}]}))));
 for(const d of dates){
  const ledger={events:1,total:18,charges:{123:{events:1,amount:18}}};
  f.records.set(key(d),{stage:'partial',updated_at:stamp,last_message:JSON.stringify({
   from:d,to:d,ids,stats:{123:18},next:ids.length,deferred:pending,excluded:[],ledger_at:stamp,ledger,
   lifecycle_checked_at:stamp,priority_ids:[123],attempts:Object.fromEntries(pending.map(id=>[id,6])),
   ledger_check:{at:stamp,reason:"OK",accepted:1,rejected:0},rows_saved:1,
   billing_scope:recovery.advertisingBillingScope(ledger,{123:18},ids,pending,[],ids.length),
   retry_after_by_campaign:Object.fromEntries(pending.map(id=>[id,cool])),retryAt:new Date(cool).toISOString()
  })});
  f.sku.push({snapshot_day:d,campaign_id:123,nm_id:456,spend:18});
 }
 for(let i=0;i<29;i++){
  f.advanceTo(start+i*60000);
  await f.schedule();
 }
 assert.equal(f.calls.length,1);
 assert.deepEqual(f.calls[0].ids,pending);
 assert.equal(f.snapshots.length,28);
 assert.equal(f.sku.filter(r=>r.spend===18).length,28);
 assert.equal(f.sku.filter(r=>r.orders===1&&r.snapshot_day===from).length,15);
 assert.equal(f.sku.length,43);
});

test('scheduler publishes 28 independent WB days after controlled reports for 15 missing campaigns',async()=>{
 const dates=Array.from({length:28},(_,i)=>new Date(Date.parse(from)+86400000*i).toISOString().slice(0,10));
 const key=d=>recovery.advertisingWindowKey(d,d);
 const stamp=new Date(start).toISOString(),cool=start+6*3600000;
 const pending=Array.from({length:15},(_,i)=>200+i),ids=[123,124,...pending];
 const f=workerFixture(ids,(batch,call,url)=>{
   const a=url.searchParams.get('beginDate'),b=url.searchParams.get('endDate');
   assert.equal(url.pathname,'/api/advert/v4/fullstats');
   return Response.json({rows:dates.filter(d=>d>=a&&d<=b).flatMap(date=>
     [123,124].map(advertId=>({advertId,date,nmId:77,placement:'search',conversionType:'direct',currency:'RUB',
       views:12,clicks:2,sum:15,orders:1,atbs:1,shks:1,sumPrice:90})))});
 },3,undefined,undefined,url=>Response.json([123,124].map(advertId=>({
    updNum:advertId,advertId,updTime:url.searchParams.get('to')+'T13:00:00+03:00',updSum:15
 }))));
 for(const d of dates){
  const ledger={events:2,total:30,charges:{123:{events:1,amount:15},124:{events:1,amount:15}}};
  const stats={123:15,124:15};
  f.records.set(key(d),{stage:'partial',updated_at:stamp,last_message:JSON.stringify({
   from:d,to:d,ids,stats,next:ids.length,deferred:pending,excluded:[],ledger_at:stamp,ledger,
   lifecycle_checked_at:stamp,priority_ids:[123,124],attempts:Object.fromEntries(pending.map(id=>[id,6])),
   period_probes:Object.fromEntries(pending.map(id=>[id,{at:stamp,solo:true,version:'v4',reason:'empty',http:200}])),
   ledger_check:{at:stamp,reason:"OK",accepted:2,rejected:0},rows_saved:2,
   billing_scope:recovery.advertisingBillingScope(ledger,stats,ids,pending,[],ids.length),
   retry_after_by_campaign:Object.fromEntries(pending.map(id=>[id,cool])),retryAt:new Date(cool).toISOString()
  })});
  for(const campaign_id of [123,124])f.sku.push({snapshot_day:d,campaign_id,nm_id:77,views:12,clicks:2,spend:15});
 }
 for(let i=0;i<64&&f.snapshots.length<28;i++){
  f.advanceTo(start+i*60000);
  await f.schedule();
 }
 assert.equal(f.calls.length,56);
 assert.equal(new Set(f.snapshots.map(s=>s.snapshot_day)).size,28);
 assert.equal(f.sku.length,56);
 for(const d of dates){
   const state=JSON.parse(f.records.get(key(d)).last_message);
   assert.equal(Object.keys(state.sparse_reports).length,15);
   assert.deepEqual(state.stats,{123:15,124:15});
   assert.deepEqual(state.scope,{requested:17,confirmed:2,excluded:15,pending:0});
 }
});
