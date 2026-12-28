import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {advertisingWindowKey,billedSkuDays} from "../lib/wb/advertising-recovery.mjs";
import {nextBillingRepair,planHistory,historyChanges,runHistoryBatches,dayMetrics,unverifiedCampaigns,
  periodPlan,nextHistoryDay,historyDates,selectHistoryWindow} from "../lib/wb/advertising-history.mjs";
import {wbBackgroundDeadline,wbBackgroundDue} from "../infra/scheduler/status.mjs";

const now=Date.parse("2026-12-18T03:00:00Z");
const stamp=new Date(now).toISOString();
const first="2026-11-20",last="2026-12-17";
const days=Array.from({length:28},(_,i)=>new Date(Date.parse(first)+86400000*i).toISOString().slice(0,10));
const entry=(day,ids=[1,2],extra={})=>({key:advertisingWindowKey(day,day),updatedAt:stamp,progress:{
  from:day,to:day,ids,next:ids.length,deferred:ids,attempts:{},excluded:[],stats:{},rows_saved:0,
  ledger_at:stamp,ledger:{charges:{1:{events:1,amount:15}},events:1,total:15},...extra}});
const row=(date,advertId=1,spend=15)=>({date,advertId,placement:"search",currency:"RUB",nmId:77,
  conversionType:"direct",views:12,clicks:2,atbs:1,orders:1,shks:1,sum:spend,sumPrice:90});
const asState=e=>({sync_key:e.key,stage:"partial",updated_at:e.updatedAt,last_message:JSON.stringify(e.progress)});
const asWindow=e=>({from:e.progress.from,to:e.progress.to,key:e.key,updatedAt:e.updatedAt});

const stalled=(day,ids)=>entry(day,[1,...ids],{stats:{1:15},priority_ids:[1],deferred:ids,
  lifecycle_checked_at:stamp,attempts:Object.fromEntries(ids.map(id=>[id,6])),
  retry_after_by_campaign:Object.fromEntries(ids.map(id=>[id,now+6*3600000])),retryAt:new Date(now+6*3600000).toISOString()});
const metrics={sum:15,sum_price:90,orders:1,atbs:1,shks:1,views:12,clicks:2,canceled:0};
const reportFor=(advertId,date)=>({advertId,...metrics,days:[{...metrics,date,
  apps:[{appType:1,nms:[{...metrics,nmId:77}]}]}]});

test("15 recurring IDs across 28 days use one period and only certify balanced residuals",()=>{
  const ids=Array.from({length:15},(_,i)=>101+i),eligible=new Set(ids);
  const entries=days.map(d=>stalled(d,ids));
  assert.equal(nextHistoryDay(entries,now),first);
  const plan=periodPlan(entries,eligible,[],now);
  assert.deepEqual([plan.from,plan.to,plan.ids],[first,last,ids]);
  const changes=historyChanges(plan,ids.map(id=>reportFor(id,first)),now,new Set(),200);
  assert.equal(changes.length,28);
  assert.equal(changes.flatMap(c=>c.rows).length,15);
  for(const c of changes){
    assert.deepEqual(c.progress.deferred,[]);
    assert.equal(c.progress.stats[1],15);
    assert.equal(c.progress.scope.confirmed,16);
    assert.equal(c.progress.period_probes[101].reason,c.progress.from===first?"reported":"balanced");
  }
});

test("period retry isolates only missing IDs, never certifies blank, invalid, conflicting or throttled reports",()=>{
  const eligible=new Set([2,3]),e=stalled(days[5],[2,3]);
  const plan=periodPlan([e],eligible,[],now);
  assert.ok(plan.from<=first&&plan.to>=last);
  const [gap]=historyChanges(plan,[reportFor(2,first)],now,new Set(),200);
  assert.deepEqual(gap.progress.deferred,[3]);
  assert.equal(gap.progress.period_probes[3].reason,"omitted");
  assert.equal(periodPlan([gap],eligible,[],now+50000),undefined);
  const solo=periodPlan([gap],eligible,[],now+61000);
  assert.deepEqual(solo.ids,[3]);
  for(const [body,code,reason] of [[[],200,"empty"],[null,204,"http"],[null,400,"http"],[{},200,"invalid"],
    [[{...reportFor(3,first),orders:2}],200,"unbalanced"]]){
    const [ch]=historyChanges(solo,body,now+61000,new Set(),code);
    assert.deepEqual(ch.progress.deferred,[3]);
    assert.equal(ch.progress.period_probes[3].reason,reason);
    assert.equal(ch.progress.period_probes[3].http,code);
    assert.equal(ch.progress.stats[3],undefined);
  }
  const [empty]=historyChanges(solo,[],now+61000,new Set(),200);
  const flat=periodPlan([empty],eligible,[],now+122000);
  assert.equal(flat.version,"v4");
  assert.deepEqual(historyChanges(flat,{rows:[]},now+122000,new Set(),200)[0].progress.deferred,[3]);
  assert.deepEqual(historyChanges(flat,{rows:[row(days[5],3)]},now+122000,new Set(),200)[0].progress.deferred,[]);
  const [conflict]=historyChanges(solo,[reportFor(3,first)],now,new Set([last+"/3"]),200);
  assert.equal(conflict.progress.period_probes[3].reason,"stored");
  assert.deepEqual(conflict.progress.deferred,[3]);
  for(const patch of [{limit_status:429},{quota_wait:true},{window_retry_at:e.progress.retryAt},
    {ledger_hints:[2,3]},{priority_ids:[1,2,3]},{ledger:{charges:{2:{events:1},3:{events:1}}}}]){
    assert.equal(periodPlan([{...e,progress:{...e.progress,...patch}}],eligible,[],now),undefined);
  }
});

test("sparse v3 requires exact period totals and no conflicting SKU or ledger",()=>{
  const entries=[first,last].map(d=>entry(d,[2],{versions:{2:"v4"}}));
  const plan=planHistory(entries,new Set([2]),[],now);
  const totals={sum:15,sum_price:90,orders:1,atbs:1,shks:1,views:12,clicks:2,canceled:0};
  const day={...totals,date:first,apps:[{appType:1,nms:[{...totals,nmId:77}]}]};
  const report={...totals,advertId:2,days:[day]};
  const check=(extra,stored)=>historyChanges(plan,[{...report,...extra}],now,stored)[1].progress.stats[2];
  assert.equal(check({}),0);
  for(const extra of [{orders:2},{sum:15.01},{views:undefined},{canceled:1},{days:[day,day]},
    {days:[{...day,date:"bad"}]},{boosterStats:[{date:last}]}])assert.equal(check(extra),undefined);
  assert.equal(check({},new Set([last+"/2"])),undefined);
  entries[1].progress.ledger.charges[2]={events:1,amount:1};
  assert.equal(check({}),undefined);
});

test("split by campaign AND day, preserve attributed orders, no fake gaps or double counting",()=>{
  const a=entry(first),b=entry(last);
  const plan=planHistory([a,b],new Set([1,2]),[],now);
  assert.deepEqual([plan.from,plan.to,plan.ids],[first,last,[1,2]]);
  const [x,y]=historyChanges(plan,{rows:[row(first),{...row(first),conversionType:"associated"},row(last,2)]},now);
  assert.equal(x.rows[0].spend,15);assert.equal(x.rows[0].orders,2);
  assert.deepEqual(x.progress.deferred,[2]);assert.deepEqual(y.progress.deferred,[1]);
  assert.equal(y.progress.billing_scope.charged_pending,1);
  assert.equal(y.progress.stats[1],undefined);
  assert.deepEqual(a.progress.deferred,[1,2]);
  const retry=planHistory([x,y],new Set([1,2]),[],now+61000);
  assert.equal(retry.version,"v3");
  const [zero,charged]=historyChanges(retry,[{advertId:1,sum:0,days:[]},{advertId:2,sum:0,days:[]}],now+61000);
  assert.deepEqual(zero.progress.deferred,[]);assert.deepEqual(charged.progress.deferred,[1]);
  assert.equal(charged.progress.stats[2],15);
});

test("bad or incomplete responses cannot erase verified metrics, even across retries",()=>{
  const a=entry(first,[1,2],{stats:{2:9},deferred:[1],rows_saved:10});
  const plan=planHistory([a],new Set([1,2]),[],now);
  for(const raw of [null,{}, {rows:[]},{rows:[row(last)]},{rows:[row(first),row(first)]},
      {rows:[row(first,1,0)]},{rows:[{...row(first),currency:"USD"}]}]){
    const [change]=historyChanges(plan,raw,now);
    assert.deepEqual(change.progress.stats,{2:9});
    assert.equal(change.rows.length,0);
    assert.deepEqual(change.progress.deferred,[1]);
    assert.equal(change.progress.rows_saved,10);
  }
  assert.equal(dayMetrics({days:[]},first,false,false),null);
  assert.equal(dayMetrics({sum:25,days:[{date:first,sum:25,apps:[]}]},first,false,false),null);
  assert.deepEqual(unverifiedCampaigns([1,2],[],a.progress.ledger,{1:0,2:9},new Map([[2,9]])),[1]);
  assert.deepEqual(unverifiedCampaigns([1,2],[],a.progress.ledger,{1:15,2:9},new Map([[1,15],[2,13]])),[2]);
  assert.deepEqual(unverifiedCampaigns([1,2],[],a.progress.ledger,{1:15,2:0},new Map([[1,15]])),[]);
});

test("queue prioritizes unresolved boundary dates even outside the 3-day and 80-day windows",async()=>{
  const old=entry("2026-10-02",[1],{ledger:null,ledger_check:{reason:"OUTSIDE_WINDOW"},retryAt:new Date(now+3600000).toISOString()});
  old.updatedAt=new Date(now-7200000).toISOString();
  const current=entry(last);
  assert.equal(nextHistoryDay([current,old],now),old.progress.from);
  const windows=[old,current].map(asWindow);
  assert.equal(historyDates(windows,new Set([last]),last).length,1);
  const db={from(){return {select(){return this},in(){return this},eq(){return {data:[asState(old)]}}}}};
  const chosen=await selectHistoryWindow(db,windows,new Set(),first,last,now);
  assert.deepEqual(chosen.days,[old.progress.from]);
  assert.equal(chosen.selected.from,old.progress.from);
  const route="/api/agents/wb-finance-ads-cron";
  assert.equal(wbBackgroundDue(route,{state:"complete",wbArchivePending:true,retryAt:stamp},now),true);
  assert.equal(Date.parse(wbBackgroundDeadline(now,new Date(now+21000).toISOString())),now+21000);
  assert.equal(Date.parse(wbBackgroundDeadline(now,new Date(now+3600000).toISOString())),now+3600000);
});

function harness(ids,dates,interval=21000){
  let time=now,guard={},calls=0;
  const state=new Map(dates.map(d=>{const e=entry(d,ids);return [e.key,asState(e)]}));
  const db={
    from(){return {select(){return this},in(){return this},eq(){return this},get data(){return [...state.values()]},
      maybeSingle(){return {data:guard}},upsert(value){guard=value;return {}}}},
    async rpc(name,{p_changes}){
      assert.equal(name,"wb_save_ad_history");
      const stamp=new Date(time).toISOString();
      for(const c of p_changes){
        assert.equal(state.get(c.key).updated_at,c.updatedAt);
        state.set(c.key,asState({...c,updatedAt:stamp}));
      }
      return {data:stamp};
    }
  };
  const fetchStats=async plan=>{
    calls++;
    assert.ok(plan.ids.length<=50);
    return {body:{rows:plan.ids.flatMap(id=>dates.map(d=>row(d,id)))}};
  };
  return {state,db,calls:()=>calls,setGuard:g=>{guard=g},advance:n=>{time+=n},
    run:(fetch=fetchStats)=>runHistoryBatches({db,days:dates,eligible:new Set(ids),metadata:[],interval,
      clock:()=>time,deadline:time+155000,fetchStats:fetch,sleep:async n=>{time+=n}})};
}

test("592 campaigns over 28 days need 12 complete flat reports, including worker restarts",async()=>{
  const ids=Array.from({length:592},(_,i)=>i+1);
  const f=harness(ids,days);
  for(let i=0;i<3;i++){await f.run();f.advance(60000);}
  assert.equal(f.calls(),12);
  for(const value of f.state.values()){
    const cp=JSON.parse(value.last_message);
    assert.equal(cp.deferred.length,0);assert.equal(cp.rows_saved,592);
    assert.equal(cp.stats[592],15);assert.equal(value.stage,"partial");
  }
});

test("respect global cooldowns and keep failed commits resumable",async()=>{
  const f=harness([1,2],[first,last]);
  f.setGuard({last_http_status:429,next_allowed_at:new Date(now+7200000).toISOString()});
  assert.equal((await f.run()).provider_http_status,429);
  assert.equal(f.calls(),0);
  f.advance(7200000);
  const saved=f.db.rpc;
  f.db.rpc=async()=>({error:new Error("reset")});
  await assert.rejects(f.run(),/reset/);
  assert.equal(JSON.parse([...f.state.values()][0].last_message).deferred.length,2);
  f.db.rpc=saved;
  assert.equal((await f.run()).history_confirmed,4);
  const slow=harness(Array.from({length:80},(_,i)=>i+1),[first,last],3600000);
  assert.equal((await slow.run()).history_requests,1);
  assert.equal((await slow.run()).history_requests,0);
  assert.equal(slow.calls(),1);
});

test("Postgres: baseline, immutable raw ledger, versioning, rollback, replay and snapshot protection",async()=>{
  const db=new PGlite();
  const sql=file=>readFileSync(new URL("../supabase/migrations/"+file,import.meta.url),"utf8");
  try{
    await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
      create table wb_sync_state(sync_key text primary key,stage text,last_message text,updated_at timestamptz,next_allowed_at timestamptz);
      grant select,insert,update on wb_sync_state to service_role;`);
    await db.exec(sql("20261030063827_wb_finance_auxiliary_cache.sql"));
    const entries=[entry(first),entry(last)];
    for(const e of entries)await db.query("insert into wb_sync_state values ($1,'partial',$2,$3,null)",[e.key,JSON.stringify(e.progress),stamp]);
    await db.exec("insert into wb_finance_ad_daily(snapshot_day,campaign_id,nm_id,spend) values ('2026-11-20',1,77,93)");
    const migration=sql("20261218160000_wb_ad_history.sql");
    await db.exec(migration);await db.exec(migration);
    await db.exec("set role service_role");
    const one=async query=>(await db.query(query)).rows[0];
    assert.equal((await one("select count(*)::int n from wb_ad_versions")).n,3);
    await db.exec("insert into wb_ad_ledger_exports values(repeat('a',64),'2026-11-20','2026-11-20','[]')");
    await assert.rejects(db.exec("delete from wb_ad_ledger_exports"),/permission denied/);
    const plan=planHistory(entries,new Set([1,2]),[],now);
    const changes=historyChanges(plan,{rows:[row(first),row(last)]},now);
    const save=updates=>db.query("select wb_save_ad_history($1::jsonb)",[JSON.stringify(updates)]);
    const corrupt=structuredClone(changes);
    corrupt[1].rows[0].nm_id=null;
    await assert.rejects(save(corrupt),/null value/);
    assert.equal((await one("select count(*)::int n from wb_sync_state where next_allowed_at is not null")).n,0);
    await save(changes);
    assert.equal((await one("select count(*)::int n from wb_finance_ad_daily")).n,2);
    assert.equal((await one("select spend::int s from wb_finance_ad_daily where snapshot_day='2026-11-20'")).s,93);
    await assert.rejects(save(changes),/Stale WB/);
    await db.exec("update wb_finance_ad_daily set spend=0 where snapshot_day='2026-11-20'");
    assert.equal((await one("select spend::int s from wb_finance_ad_daily where snapshot_day='2026-11-20'")).s,93);
    await db.exec("update wb_finance_ad_daily set spend=94 where snapshot_day='2026-11-20'");
    assert.equal((await one("select (previous_value->>'spend')::numeric::int s from wb_ad_versions where reason='UPDATE'")).s,93);
    assert.equal((await one("select count(*)::int n from wb_finance_ad_snapshots")).n,0);
    await db.exec("insert into wb_finance_ad_snapshots(snapshot_day) values ('2026-12-17')");
    const fresh=(await one("select updated_at::text as t from wb_sync_state order by sync_key desc limit 1")).t;
    await assert.rejects(save([{...changes[1],updatedAt:fresh}]),/Stale WB/);
    await assert.rejects(db.exec("delete from wb_ad_versions"),/permission denied/);
    await db.exec("set role authenticated");
    await assert.rejects(save(changes),/permission denied/);
  }finally{await db.close();}
});

test("28 billed days verified independently of missing background stats, without manufacturing snapshots",()=>{
  const states=days.map(day=>asState(entry(day,[1,2],{stats:{1:15},rows_saved:2,deferred:[2],
    ledger_check:{reason:"OK",at:stamp,accepted:1,rejected:0}})));
  const rows=days.flatMap(snapshot_day=>[1,2].map(nm_id=>({snapshot_day,campaign_id:1,nm_id,spend:7.5})));
  const later=now+86400000;
  assert.equal(billedSkuDays(days,states,rows,later).size,28);
  assert.equal(billedSkuDays(days,states,rows.slice(1),later).size,27);
  assert.equal(billedSkuDays(days,states,[...rows,rows[0]],later).size,27);
  for(const patch of [{deferred:[1,2]},{ledger_check:{rejected:1}},{stats:{1:16}},{ledger_at:"2026-01-01"},{excluded:[1]}]){
    const cp={...JSON.parse(states[0].last_message),...patch};
    assert.equal(billedSkuDays([first],[asState({key:states[0].sync_key,progress:cp})],rows,later).size,0);
  }
});

test("invalid v4 metrics cannot discard a valid billed peer, repeated priority misses use a single day",()=>{
  const plan=planHistory([entry(first)],new Set([1,2]),[],now);
  const [result]=historyChanges(plan,{rows:[row(first),row(first,2,-1)]},now);
  assert.deepEqual(result.progress.deferred,[2]);
  assert.equal(result.progress.stats[1],15);
  const retry=planHistory([first,last].map(d=>entry(d,[1,2],{attempts:{1:3},priority_ids:[1]})),new Set([1,2]),[],now);
  assert.deepEqual([retry.ids,retry.from,retry.to,retry.targets.length],[[1],first,first,1]);
  assert.deepEqual(historyChanges(retry,{rows:[]},now)[0].progress.deferred,[1,2]);
});

test("stalled background reports probe just one day without inventing zeros on adjacent dates",()=>{
  const entries=[first,last].map(d=>entry(d,[1,2],{attempts:{2:7},versions:{2:"v4"},
    priority_ids:[1],stats:{1:15},deferred:[2]}));
  const plan=planHistory(entries,new Set([1,2]),[],now);
  assert.deepEqual([plan.version,plan.from,plan.to,plan.ids],["v3",first,first,[2]]);
  const changes=historyChanges(plan,[{advertId:2,sum:0,days:[]}],now);
  assert.equal(changes.length,1);
  assert.equal(changes[0].progress.stats[2],0);
  assert.deepEqual(entries[1].progress.deferred,[2]);
  assert.deepEqual(historyChanges(plan,[],now)[0].progress.deferred,[2]);
});

test("earlier missing SKU is repaired without resetting other campaigns or bypassing a rate limit",async()=>{
 const cp=entry(first,[1,2],{stats:{1:15},deferred:[2],rows_saved:1,
  ledger_check:{reason:"OK",at:stamp,accepted:1,rejected:0}});
 const db={from(){return {select(){return this},in(){return this},order(){return this},range(){return {data:[]}}}}};
 const pick=()=>nextBillingRepair(db,[cp],[asState(cp)],now);
 assert.deepEqual((await pick()).repair,[1]);
 cp.progress.limit_status=429;cp.progress.retryAt=new Date(now+60000).toISOString();
 assert.equal(await pick(),undefined);
 delete cp.progress.limit_status;
 cp.progress.billing_review_at=stamp;
 assert.equal(await pick(),undefined);
 delete cp.progress.billing_review_at;
 cp.progress.ledger_check.rejected=1;
 assert.deepEqual((await pick()).repair,[]);
 assert.deepEqual(cp.progress.deferred,[2]);
});

// Exactly the rolling 28-day path, with paid controls and background probes.
function sparseFixture(day,patch={}){
 const ids=Array.from({length:15},(_,i)=>101+i);
 const f=harness([1,2,...ids],[day]);
 const e=stalled(day,ids);
 Object.assign(e.progress,{ids:[1,2,...ids],next:17,stats:{1:15,2:15},rows_saved:2,priority_ids:[1,2],
  ledger_check:{at:stamp,accepted:2,rejected:0,reason:"OK"},
  ledger:{charges:{1:{events:1,amount:15},2:{events:1,amount:15}},events:2,total:30},
  period_probes:Object.fromEntries(ids.map(id=>[id,{at:stamp,solo:true,version:"v4",reason:"empty",http:200}])),...patch});
 f.state.set(e.key,asState(e));
 const stored=[1,2].map(campaign_id=>({campaign_id,snapshot_day:day,nm_id:77,spend:15,views:12,clicks:2}));
 const from=f.db.from.bind(f.db);
 f.db.from=table=>table!=="wb_finance_ad_daily"?from(table):{
   select(){return this},gte(){return this},lte(){return this},in(){return this},order(){return this},
   range(){return {data:stored}}
 };
 const stats=()=>[row(day,1),row(day,2)];
 return {...f,e,stored,stats,progress:()=>JSON.parse(f.state.get(e.key).last_message)};
}

test("28 WB days: recheck sparse fullstats against persisted paid controls without fabricating SKU rows",async()=>{
 let published=0;
 for(const day of days){
   const f=sparseFixture(day),calls=[];
   const otherDay=day===first?last:first;
   const reply=await f.run(async plan=>{
     calls.push([plan.from,plan.to,plan.ids.length]);
     const rows=f.stats();
     if(plan.from!==plan.to)rows.push(row(otherDay,104));
     return {httpStatus:200,body:{rows}};
   });
   assert.deepEqual(calls,[[first,last,17],[day,day,17]]);
   const p=f.progress();
   assert.equal(reply.rows_saved,0);
   assert.equal(reply.history_confirmed,15);
   assert.equal(Object.keys(p.sparse_reports).length,15);
   assert.deepEqual(p.stats,{1:15,2:15});
   assert.deepEqual(p.deferred,[]);
   assert.equal(nextHistoryDay([{progress:p}],now+60000),day);
   const totals=new Map([[1,15],[2,15]]);
   const bad=unverifiedCampaigns(p.ids,p.excluded,p.ledger,p.stats,totals);
   if(!bad.length&&!p.deferred.length)published++;
   assert.deepEqual(unverifiedCampaigns(p.ids,p.excluded,p.ledger,p.stats,new Map([...totals,[104,0]])),[104]);
   p.ledger.charges[105]={events:1,amount:1};
   assert.deepEqual(unverifiedCampaigns(p.ids,p.excluded,p.ledger,p.stats,totals),[105]);
 }
 assert.equal(published,28);
});

test("WB: no coverage on blank, duplicate, truncated, disputed, throttled or contradictory control export",async()=>{
 for(const failure of ["blank","duplicate","truncated","cost","stored","window","http","orders","control","malformed","missingDay","storedSku","storedSpend","unsupportedDay"]){
   const f=sparseFixture(last);
   if(failure==="stored")f.stored.push({campaign_id:101,snapshot_day:last,nm_id:55,spend:0});
   if(failure==="missingDay")f.stored.push({campaign_id:101,snapshot_day:first,nm_id:55,spend:0});
   if(failure==="control")f.stored[0].views++;
   if(failure==="storedSku"||failure==="storedSpend")f.stored.push({
     campaign_id:101,snapshot_day:first,nm_id:failure==="storedSku"?55:77,spend:failure==="storedSku"?15:16
   });
   await f.run(async plan=>{
     let rows=f.stats();
     if(plan.from===plan.to&&failure==="unsupportedDay")throw Object.assign(Error("unsupported"),{httpStatus:422});
     if(plan.from!==plan.to){
       if(failure==="storedSku"||failure==="storedSpend")rows.push(row(first,101));
       if(failure==="blank")rows=[];
       if(failure==="duplicate")rows.push(row(last,2));
       if(failure==="truncated")rows.pop();
       if(failure==="cost")rows[1].sum++;
       if(failure==="window")rows.push(row(last,101));
       if(failure==="orders")rows.push({...row(last,101,0),conversionType:"associated"});
       if(failure==="http")return {httpStatus:204};
       if(failure==="malformed")return {httpStatus:200,body:{rows},invalid:true};
     }
     return {httpStatus:200,body:{rows}};
   });
   assert.ok(f.progress().deferred.includes(101),failure);
   assert.equal(f.progress().stats[101],undefined);
 }
 const f=sparseFixture(last);
 f.setGuard({next_allowed_at:new Date(now+3600000).toISOString(),last_http_status:429});
 assert.equal((await f.run()).provider_http_status,429);
 assert.equal(f.calls(),0);
 assert.equal(f.progress().deferred.length,15);
});

test("WB: retain a real attributed order without spend and block stale or disputed billing",async()=>{
 const f=sparseFixture(last);
 const r=await f.run(async()=>({httpStatus:200,body:{rows:[...f.stats(),{...row(last,101,0),conversionType:"associated"}]}}));
 assert.equal(r.rows_saved,1);
 assert.equal(f.progress().stats[101],0);
 assert.ok(!f.progress().excluded.includes(101));
 for(const patch of [{ledger_at:new Date(now-3600001).toISOString()},{ledger_hints:[101]},
    {ledger_check:{reason:"DAY_MISMATCH",rejected:1}},{priority_ids:[101]}]){
   const broken=sparseFixture(last,patch);
   await broken.run(async()=>({httpStatus:200,body:{rows:broken.stats()}}));
   assert.ok(broken.progress().deferred.includes(101));
 }
});
