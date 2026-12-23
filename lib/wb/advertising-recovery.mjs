import {nextAdvertisingRetry,restoreAdvertisingRetry} from "./advertising-retry.mjs";

// Separate durable cursors for the latest rolling window and old recovery.
export const RECENT_KEY="wb_ad_fullstats_recent_progress";
export const HISTORY_KEY="wb_ad_fullstats_progress"; // Preserve existing October checkpoint.
const shift=(day,n)=>new Date(Date.parse(day+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
const valid=d=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
export function chooseAdvertisingWindow(from,to,covered,recent,history,first="2026-10-01"){
 const pending=(p,min,max)=>p?.stage==="partial"&&valid(p.from)&&valid(p.to)&&p.from>=min&&p.to<=max&&p.from<=p.to&&Date.parse(p.to)-Date.parse(p.from)<=27*86400000;
 const currentGap=Array.from({length:28},(_,i)=>shift(from,i)).find(d=>!covered.has(d));
 // Finish a recent checkpoint even across midnight, but never let October
 // occupy this lane. Keep an overlapping cursor until its work is confirmed.
 if(pending(recent,shift(from,-27),to)&&recent.to>=from)return {key:RECENT_KEY,from:recent.from,to:recent.to};
 if(currentGap)return {key:RECENT_KEY,from:currentGap,to};
 const historicalMin=first>shift(to,-79)?first:shift(to,-79);
 if(pending(history,historicalMin,shift(from,-1)))return {key:HISTORY_KEY,from:history.from,to:history.to};
 for(let d=historicalMin;d<from;d=shift(d,1))if(!covered.has(d))return {key:HISTORY_KEY,from:d,to:shift(d,27)<from?shift(d,27):shift(from,-1)};
 // Once both queues are complete, refresh the recent week only.
 return {key:RECENT_KEY,from:shift(to,-6),to};
}

const spanPrefix="wb_ad_fullstats_scheduler_span_";
export const advertisingWindowKey=(from,to)=>spanPrefix+from+"_"+to;

function parseWindowKey(key){
 const [from,to]=key.slice(spanPrefix.length).split("_");
 return {from,to};
}

export function schedulerSeedRetryAt(progress,now){
 if(!progress.retryAt||!Array.isArray(progress.deferred)||!Array.isArray(progress.ids))return progress.retryAt;
 const retry=restoreAdvertisingRetry(progress,progress.deferred,now);
 if(retry.windowRetryAt)return retry.windowRetryAt;
 if(progress.next<progress.ids.length)return undefined;
 return nextAdvertisingRetry(progress.deferred,retry.byCampaign,now);
}

// Legacy checkpoints carry their period inside their JSON. New checkpoints
// encode it in the key, so selecting the next job never reads their ledgers.
export async function readSchedulerAdvertisingWindows(db,from,to){
 const legacy=db.from("wb_sync_state").select("sync_key,stage,last_message,updated_at")
  .in("sync_key",[RECENT_KEY,HISTORY_KEY]).eq("stage","partial");
 const dated=async()=>{
  const data=[];
  for(let offset=0;;offset+=500){
   const page=await db.from("wb_sync_state").select("sync_key,stage,next_allowed_at,updated_at")
  .gte("sync_key",spanPrefix+shift(from,-27)).lt("sync_key",spanPrefix+shift(to,1)).eq("stage","partial")
    .order("sync_key").range(offset,offset+499);
   if(page.error)throw page.error;
   data.push(...page.data);
   if(page.data.length<500)return {data,error:null};
  }
 };
 const [oldRows,newRows]=await Promise.all([legacy,dated()]);
 if(oldRows.error)throw oldRows.error;
 if(newRows.error)throw newRows.error;
 const now=Date.now();
 const windows=(oldRows.data??[]).map(row=>{
  let progress={};
  try{progress=JSON.parse(row.last_message)||{};}catch{}
  return {key:row.sync_key,stage:row.stage,from:progress.from,to:progress.to,retryAt:schedulerSeedRetryAt(progress,now),updatedAt:row.updated_at};
 });
 for(const row of newRows.data??[]){
  const period=parseWindowKey(row.sync_key);
  if(period.to>=from&&period.from<=to)
   windows.push({key:row.sync_key,...period,stage:row.stage,retryAt:row.next_allowed_at,updatedAt:row.updated_at});
 }
 return windows;
}

const timestamp=value=>Date.parse(value)||0;
function missingWindow(start,end,covered,active){
 const missing=day=>!covered.has(day)&&!active.some(w=>w.from<=day&&day<=w.to);
 for(let from=start;from<=end;from=shift(from,1)){
  if(!missing(from))continue;
  let to=from;
  for(let i=1;i<28;i++){
   const next=shift(to,1);
   if(next>end||!missing(next))break;
   to=next;
  }
  return {from,to};
 }
 return null;
}
export function chooseSchedulerAdvertisingWindow(from,to,covered,windows,now=Date.now(),freshFirst=false,dailyRecovery=false){
 const earliestAllowed=shift(to,-79);
 const first=earliestAllowed>"2026-10-01"?earliestAllowed:"2026-10-01";
 const partial=windows.filter(w=>w.stage==="partial"&&valid(w.from)&&valid(w.to)&&
  w.from<=w.to&&w.to>=first&&w.to<=to&&Date.parse(w.to)-Date.parse(w.from)<=27*86400000);
 const active=partial.filter(w=>w.key.startsWith(spanPrefix));
 for(const seedKey of [RECENT_KEY,HISTORY_KEY]){
  const seed=partial.find(w=>w.key===seedKey);
  if(!seed||active.some(w=>w.from<=seed.to&&seed.from<=w.to))continue;
  // Manual cursors may remain partial after the scheduler finished its copy.
  if(missingWindow(seed.from,seed.to,covered,[]))active.push(seed);
 }
 function choose(period){
  return {from:period.from,to:period.to,key:advertisingWindowKey(period.from,period.to),
   ...([RECENT_KEY,HISTORY_KEY].includes(period.key)?{seedKey:period.key}:{})};
 }
 // A legacy multi-day cursor cannot establish which day's costs were
 // verified. Resume existing daily cursors and fill uncovered days newest
 // first. Leave old windows intact for dates outside this rolling period.
 if(dailyRecovery){
  const single=active.filter(w=>w.from===w.to&&w.from>=from&&!covered.has(w.from));
  const due=single.filter(w=>timestamp(w.retryAt)<=now).sort((a,b)=>timestamp(a.updatedAt)-timestamp(b.updatedAt));
  const today=single.find(w=>w.from===to);
  if(freshFirst&&!covered.has(to)&&(!today||timestamp(today.retryAt)<=now))return choose(today??{from:to,to});
  const missing=[];
  for(let d=to;d>=from;d=shift(d,-1)){
   if(!covered.has(d)&&!single.some(w=>w.from===d))missing.push(d);
  }
  if(missing.length){
   const d=missing[0];return choose({from:d,to:d});
  }
  if(due.length)return choose(due[0]);
  // Do not replay an overlapping legacy report for an already split day.
  const earlier=active.filter(w=>w.to<from&&timestamp(w.retryAt)<=now)
   .sort((a,b)=>timestamp(a.updatedAt)-timestamp(b.updatedAt));
  if(earlier.length)return choose(earlier[0]);
  if(single.length)return choose(single.sort((a,b)=>timestamp(a.retryAt)-timestamp(b.retryAt))[0]);
 }
 const newest=active.find(w=>w.from<=to&&w.to>=to&&timestamp(w.retryAt)<=now);
 if(freshFirst&&!covered.has(to)){
  if(!active.some(w=>w.from<=to&&w.to>=to))return choose({from:to,to});
  if(newest)return choose(newest);
 }
 const recentGap=missingWindow(from,to,covered,active);
 if(recentGap)return choose(recentGap);
 // Old checkpoints and today's continuation both receive turns.
 const ready=active.filter(w=>timestamp(w.retryAt)<=now).sort((a,b)=>timestamp(a.updatedAt)-timestamp(b.updatedAt));
 if(ready.length)return choose(ready[0]);
 const historyGap=missingWindow(first,shift(from,-1),covered,active);
 if(historyGap)return choose(historyGap);
 if(active.length){
  const earliest=active.reduce((a,b)=>timestamp(a.retryAt)<=timestamp(b.retryAt)?a:b);
  return choose(earliest);
 }
 return choose({from:shift(to,-6),to});
}

// A window can wait longer than another one. The dispatcher polls again
// for the independent window; executeAds still observes the saved deadline.
export function advertisingRouteRetryAt(selected,result,from,to,covered,windows,now=Date.now(),freshFirst=false,minimumGapMs=900000,dailyRecovery=false){
 if(!result.retryAt||result.diagnostic_code==="RATE_LIMIT"||result.provider_http_status===429)return result.retryAt;
 const retry=timestamp(result.retryAt);
 if(retry<=now+minimumGapMs)return result.retryAt;
 const remaining=windows.filter(w=>w.key!==selected.key&&w.key!==selected.seedKey);
 remaining.push({...selected,stage:"partial",retryAt:result.retryAt,updatedAt:new Date(now).toISOString()});
 const next=chooseSchedulerAdvertisingWindow(from,to,covered,remaining,now,freshFirst,dailyRecovery);
 if(next.key===selected.key)return result.retryAt;
 const due=timestamp(remaining.find(w=>w.key===next.key||w.key===next.seedKey)?.retryAt);
 return new Date(Math.min(retry,Math.max(now+minimumGapMs,due))).toISOString();
}
export function batchSize(ids,attempts,retrying){
 if(!retrying)return 50;
 // Reduce the troublesome prefix without punishing unrelated campaigns.
 if((attempts[ids[0]]??0)>=2)return 1;
 const boundary=ids.slice(0,10).findIndex(id=>(attempts[id]??0)>=2);
 return boundary>0?boundary:10;
}
export function missingCampaigns(batch,response){
 // Do not infer zero spend from a missing ID or a structurally incomplete
 // campaign object. An explicitly returned campaign with days:[] is evidence.
 const present=new Set(response.filter(x=>x&&Number.isSafeInteger(Number(x.advertId))&&Array.isArray(x.days)&&
   (x.days.length>0||Number(x.sum??0)===0)&&x.days.every(d=>d&&typeof d.date==='string'&&Array.isArray(d.apps)&&
    (Number(d.sum??0)===0||d.apps.some(a=>Array.isArray(a?.nms)&&a.nms.length>0)))).map(x=>Number(x.advertId)));
 return batch.filter(id=>!present.has(id));
}

// Billing dates and attributed statistics are different facts. A charge is
// positive evidence of activity; absence of a charge alone is NOT evidence
// that there were no impressions, clicks or attributed orders.
export function inspectAdvertisingCharges(rows,from,to){
 /** @type {Record<number,{amount:number,events:number}>} */
 const charges={};
 /** @type {Record<string,number>} */
 const reasons={};
 const seen=new Set(),hints=new Set();
 let total=0,events=0;
 const reject=reason=>{reasons[reason]=(reasons[reason]??0)+1;};
 if(!Array.isArray(rows))reject("INVALID_BODY");
 else for(const r of rows){
  if(!r||!Number.isSafeInteger(r.advertId)||r.advertId<=0||!Number.isFinite(r.updSum)){
   reject("INVALID_ROW");continue;
  }
  // An undated document is a reason to fetch statistics, never a date or a zero.
  hints.add(r.advertId);
  if(!Number.isSafeInteger(r.updNum)){reject("INVALID_DOCUMENT");continue;}
  if(!r.updTime){reject("MISSING_TIME");continue;}
  if(typeof r.updTime!=="string"||!Number.isFinite(Date.parse(r.updTime))||!valid(r.updTime.slice(0,10))){
   reject("INVALID_TIME");continue;
  }
  const day=r.updTime.slice(0,10);
  if(day<from||day>to){reject("OUTSIDE_WINDOW");continue;}
  const key=JSON.stringify([r.updNum,r.updTime,r.advertId,r.updSum]);
  if(seen.has(key)){reject("DUPLICATE");continue;}
  seen.add(key);
  const c=charges[r.advertId]??={amount:0,events:0};
  c.amount+=r.updSum;c.events++;total+=r.updSum;events++;
 }
 const rejected=Object.values(reasons).reduce((a,v)=>a+v,0);
 return {ledger:rejected?null:{charges,total,events},hints:[...hints],diagnostic:{
  reason:Object.keys(reasons)[0]??"OK",reasons,received:Array.isArray(rows)?rows.length:0,
  accepted:events,rejected,accepted_total:Math.round(total*100)/100}};
}
export function readAdvertisingCharges(rows,from,to){
 return inspectAdvertisingCharges(rows,from,to).ledger;
}
// A one-day WB export can contain settlement documents dated outside
// that day. Certify the dated subset only when a second, wider request
// independently returns exactly the same documents for this day. Never
// move an ambiguous document into the selected day or deduplicate it.
export function reconcileAdvertisingDay(exact,overlap,day){
 if(!valid(day)||!Array.isArray(exact)||!Array.isArray(overlap))return null;
 const compare=rows=>{
  // Reject placeholders (including 0001-01-01), arbitrary remote dates
  // and duplicate documents even outside the requested calendar day.
  const checked=inspectAdvertisingCharges(rows,shift(day,-30),shift(day,1));
  if(!checked.ledger)return null;
  const documents=rows.filter(r=>r.updTime.slice(0,10)===day);
  if(!documents.length)return null;
  return {documents,signature:documents.map(r=>JSON.stringify([r.advertId,r.updNum,r.updTime,r.updSum])).sort().join("\n")};
 };
 const a=compare(exact),b=compare(overlap);
 if(!a||!b||a.documents.length===exact.length||a.signature!==b.signature)return null;
 const result=inspectAdvertisingCharges(a.documents,day,day);
 if(!result.ledger)return null;
 return {...result,diagnostic:{...result.diagnostic,reason:"MATCHED_DAY",received:exact.length,
  outside:exact.length-a.documents.length,overlap_received:overlap.length}};
}

// WB can return yesterday's settlement in a request for the preceding
// day. Rebuild the exact export as (both days) minus (preceding day),
// then compare document identities, not amounts or campaign counts.
// Never move a document from the other export into this day's charges.
export function reconcileAdvertisingBoundary(exact,overlap,previous,day){
 if(!valid(day)||![exact,overlap,previous].every(Array.isArray))return null;
 const key=r=>JSON.stringify([r.advertId,r.updNum,r.updTime,r.updSum]);
 const start=shift(day,-1);
 const a=inspectAdvertisingCharges(exact,day,day);
 const diagnostic={...a.diagnostic,reason:"DAY_MISMATCH",overlap_received:overlap.length,
  previous_received:previous.length,missing_documents:0,extra_documents:0,
  previous_posted_today:0,earlier:0,later:0,invalid_documents:0,outside_total:0};
 const fail=()=>({ledger:null,hints:a.hints,diagnostic});
 if(a.diagnostic.accepted<1||!a.diagnostic.rejected||a.diagnostic.reasons.OUTSIDE_WINDOW!==a.diagnostic.rejected)return fail();
 diagnostic.outside_total=Math.round(exact.filter(r=>r.updTime.slice(0,10)!==day).reduce((sum,r)=>sum+r.updSum,0)*100)/100;
 diagnostic.earlier=exact.filter(r=>r.updTime.slice(0,10)<day).length;
 diagnostic.later=exact.filter(r=>r.updTime.slice(0,10)>day).length;
 // The adjacent export is allowed to spill into the next date as well.
 // Reject placeholders, ambiguous times, duplicates and impossible sums.
 for(const rows of [exact,overlap,previous]){
  const result=inspectAdvertisingCharges(rows,shift(start,-30),shift(day,1));
  diagnostic.invalid_documents+=result.diagnostic.rejected;
 }
 if(diagnostic.invalid_documents)return fail();
 const combined=new Map(overlap.map(r=>[key(r),r]));
 const original=new Set(exact.map(key));
 const neighbor=new Set(previous.map(key));
 diagnostic.previous_posted_today=previous.filter(r=>r.updTime.slice(0,10)===day).length;
 for(const id of neighbor){
  if(original.has(id))diagnostic.invalid_documents++;
  if(!combined.delete(id))diagnostic.missing_documents++;
 }
 for(const id of original)if(!combined.delete(id))diagnostic.missing_documents++;
 diagnostic.extra_documents=combined.size;
 if(diagnostic.invalid_documents||diagnostic.missing_documents||diagnostic.extra_documents)return fail();
 const dated=exact.filter(r=>r.updTime.slice(0,10)===day);
 const checked=inspectAdvertisingCharges(dated,day,day);
 if(!checked.ledger)return fail();
 return {ledger:checked.ledger,hints:checked.hints,diagnostic:{...diagnostic,
  reason:"MATCHED_BOUNDARY",outside:a.diagnostic.rejected,rejected:0,reasons:{}}};
}

// One additional comparison for a previous two-request mismatch. A quota,
// transport error or prior third request keeps its entire backoff.
export function ledgerRetryTime(progress){
 const d=progress?.ledger_check;
 const until=progress?.ledger_retry??0;
 const checked=Date.parse(d?.at);
 return d?.reason==="DAY_MISMATCH"&&d.http===200&&d.previous_received==null&&
  Number.isFinite(checked)&&until<=checked+12*60000?Math.min(until,checked+3*60000):until;
}

// A future fullstats retry for unbilled campaigns must not starve
// yesterday's ledger. Never override a provider or listing cooldown.
export function dueBillingDay(rows,through,covered,now=Date.now()){
 for(let n=0;n<3;n++){
  const day=shift(through,-n),key=advertisingWindowKey(day,day);
  if(covered.has(day))continue;
  const row=rows.find(r=>r.sync_key===key);
  if(!row){if(!n)return {key,from:day,to:day};continue;}
  if(row.stage!=="partial")continue;
  let p;try{p=JSON.parse(row.last_message);}catch{continue;}
  if(!p||p.from!==day||p.to!==day||!Array.isArray(p.ids)||!p.ids.length)continue;
  if(Date.parse(p.listing_retry_at)>now||p.limit_status===429&&Date.parse(p.retryAt)>now)continue;
  const age=now-Date.parse(p.ledger_at);
  if(p.ledger&&age>=0&&(n>0||age<50*60000))continue;
  if(ledgerRetryTime(p)>now)continue;
  return {key,from:day,to:day};
 }
 return null;
}
export function activityEvidence(ids,metadata,ledger,from,to){
 const byId=new Map(Array.isArray(metadata)?metadata.filter(x=>x&&Number.isSafeInteger(x.advertId)).map(x=>[x.advertId,x]):[]);
 const outside=[],billed=[],unknown=[];
 for(const id of ids){
  const c=ledger?.charges?.[id],m=byId.get(id);
  if(c?.events>0){billed.push(id);continue;}
  // Creation after the requested period proves the campaign could not
  // have run then. Do not infer this from its current status or last start.
  const created=m?.timestamps?.created;
  const createdValid=typeof created==="string"&&valid(created.slice(0,10))&&Number.isFinite(Date.parse(created));
  if(ledger&&createdValid&&created.slice(0,10)>shift(to,1)){outside.push(id);continue;}
  // WB documents a 14-day associated-conversion window after the click.
  // Allow 21 days (attribution + stopping/timezone margin), require a
  // terminal status and a credible end timestamp, not just a paused state.
  const ended=m?.timestamps?.ended;
  if(ledger&&m?.status===7&&createdValid&&typeof ended==="string"&&valid(ended.slice(0,10))&&Number.isFinite(Date.parse(ended))&&Date.parse(ended)>=Date.parse(created)&&ended.slice(0,10)<shift(from,-21)){outside.push(id);continue;}
  unknown.push(id);
 }
 return {outside,billed,unknown};
}
export function classifyMissingStats(batch,response,empty){
 if(empty)return {missing:[...batch],reason:"EMPTY_BODY",absent:batch.length,malformed:0};
 const missing=missingCampaigns(batch,response),returned=new Set(response.map(x=>Number(x?.advertId)));
 const absent=missing.filter(id=>!returned.has(id)).length,malformed=missing.length-absent;
 return {missing,reason:malformed?"INCOMPLETE_STRUCTURE":absent?"CAMPAIGN_OMITTED":"NONE",absent,malformed};
}
export function advertisingReconciliation(ledger,stats,ids,excluded){
 if(!ledger)return null;
 const scope=new Set(ids),exempt=new Set(excluded);
 const chargedUnmapped=Object.keys(ledger.charges).map(Number).filter(id=>!scope.has(id)||exempt.has(id));
 const statisticalTotal=ids.every(id=>exempt.has(id)||Object.hasOwn(stats,id)&&Number.isFinite(stats[id]))?Object.values(stats).reduce((a,b)=>a+Number(b),0):null;
 return {billing_total:Math.round(ledger.total*100)/100,statistical_total:statisticalTotal===null?null:Math.round(statisticalTotal*100)/100,
 difference:statisticalTotal===null?null:Math.round((ledger.total-statisticalTotal)*100)/100,billing_events:ledger.events,charged_unmapped:chargedUnmapped.length,
 excluded:excluded.length,comparison:"billing_date_vs_statistical_period"};
}


// The v4 response is a flat list, not the nested v3 report. Adapt it to
// the aggregate contract only after validating identity, dates and metrics.
// A missing campaign stays missing, including an empty rows list.
export function normalizeFlatStats(raw,batch,from,to){
 if(!raw||!Array.isArray(raw.rows))throw Error("WB fullstats v4: rows missing");
 const allowed=new Set(batch),seen=new Set(),campaigns=new Map();
 const amount=(v,name,integer=false)=>{
  if(typeof v!=="number"||!Number.isFinite(v)||v<0||(integer&&!Number.isSafeInteger(v)))
   throw Error("WB fullstats v4: invalid "+name);
  return v;
 };
 for(const row of raw.rows){
  if(!row||!Number.isSafeInteger(row.advertId)||!allowed.has(row.advertId)||
   !Number.isSafeInteger(row.nmId)||row.nmId<=0||!valid(row.date)||row.date<from||row.date>to||
   typeof row.placement!=="string"||!row.placement||
   !["direct","associated","multicard"].includes(row.conversionType)||row.currency!=="RUB")
   throw Error("WB fullstats v4: invalid dimensions or currency");
  const key=JSON.stringify([row.advertId,row.nmId,row.date,row.placement,row.conversionType]);
  if(seen.has(key))throw Error("WB fullstats v4: duplicate dimensions");
  seen.add(key);
  const direct=row.conversionType==="direct";
  const item={nmId:row.nmId,views:direct?amount(row.views,"views",true):0,
   clicks:direct?amount(row.clicks,"clicks",true):0,sum:direct?amount(row.sum,"sum"):0,
   orders:amount(row.orders,"orders",true),atbs:amount(row.atbs,"atbs",true),
   shks:amount(row.shks,"shks",true),sum_price:amount(row.sumPrice,"sumPrice")};
  let campaign=campaigns.get(row.advertId);
  if(!campaign){campaign={advertId:row.advertId,sum:0,days:[],source:"fullstats_v4"};campaigns.set(row.advertId,campaign);}
  let day=campaign.days.find(d=>d.date===row.date);
  if(!day){day={date:row.date,sum:0,apps:[{nms:[]}]};campaign.days.push(day);}
  day.apps[0].nms.push(item);day.sum+=item.sum;campaign.sum+=item.sum;
 }
 return [...campaigns.values()];
}

export function normalizeCampaignMetadata(raw,ids,version){
 if(!raw||!Array.isArray(raw.adverts))return [];
 const requested=new Set(ids),rows=new Map(),seen=new Set();
 for(const item of raw.adverts){
  const id=Number(version===2?item?.id:item?.advertId);
  if(!requested.has(id)||!Number.isSafeInteger(id)||!Number.isInteger(item?.status))continue;
  if(seen.has(id)){rows.delete(id);continue;}
  seen.add(id);
  const times=item.timestamps??{};
  const date=v=>typeof v==="string"&&valid(v.slice(0,10))&&Number.isFinite(Date.parse(v))?v:null;
  rows.set(id,{advertId:id,status:item.status,timestamps:{created:date(times.created),ended:date(times.ended),updated:date(times.updated),started:times.started??null,invalidEnd:times.ended!=null&&!date(times.ended)},source:version});
 }
 return [...rows.values()];
}
// A pause alone says nothing about a historical date. Require both WB
// clocks to predate the attribution margin, with no evidence of activity.
export function inactiveAdvertisingIds(ids,groups,metadata,day,ledger,protectedIds){
 if(!ledger?.charges||!valid(day))return [];
 const listing=new Map(),details=new Map();
 for(const group of groups)for(const item of group.advert_list??[]){
  const id=Number(item.advertId);
  listing.set(id,listing.has(id)?null:{status:group.status,time:item.changeTime});
 }
 for(const row of metadata)details.set(row.advertId,details.has(row.advertId)?null:row);
 const cutoff=Date.parse(shift(day,-21)+"T00:00:00+03:00");
 const time=value=>typeof value==="string"&&valid(value.slice(0,10))&&/(?:Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN;
 return ids.filter(id=>{
  const entry=listing.get(id),detail=details.get(id),t=detail?.timestamps;
  if(!entry||![7,11].includes(entry.status)||detail?.status!==entry.status||detail.source!==3||
    !t||t.invalidEnd||ledger.charges[id]||protectedIds.has(id))return false;
  const created=time(t.created),changed=time(entry.time),updated=time(t.updated);
  return created>=Date.UTC(2000,0,1)&&[changed,updated].every(n=>n>=created&&n<cutoff)&&
   [t.started,t.ended].every(v=>v==null||(time(v)>=created&&time(v)<=Math.min(changed,updated)));
 });
}

export function confirmedAdvertisingScope(ids,deferred,excluded,next,stats){
 const skip=new Set(excluded),pending=new Set([...ids.slice(next),...deferred].filter(id=>!skip.has(id)));
 return {requested:ids.length,confirmed:ids.filter(id=>!pending.has(id)&&!skip.has(id)&&Object.hasOwn(stats,id)).length,
  excluded:ids.filter(id=>skip.has(id)).length,pending:pending.size};
}


// Preflight only unverified campaigns. Confirmed rows are not retroactively
// removed by metadata; a positive billing event always wins over exclusion.
export function preflightAdvertisingScope(ids,next,deferred,excluded,stats,metadata,ledger,from,to){
 const skip=new Set(excluded),pending=[...new Set([...ids.slice(next),...deferred])].filter(id=>!skip.has(id)&&!Object.hasOwn(stats,id));
 const evidence=activityEvidence(pending,metadata,ledger,from,to);
 for(const id of evidence.outside)skip.add(id);
 return {excluded:[...skip],deferred:deferred.filter(id=>!skip.has(id)),newlyExcluded:evidence.outside};
}
export function advertisingBillingScope(ledger,stats,ids,deferred,excluded,next){
 if(!ledger)return null;
 const eligible=new Set(ids),skip=new Set(excluded),pending=new Set([...ids.slice(next),...deferred]);
 const billed=Object.entries(ledger.charges).filter(([,v])=>v.events>0);
 const confirmed=[],unconfirmed=[];
 for(const [key,value] of billed){
  const id=Number(key);
  (eligible.has(id)&&!skip.has(id)&&!pending.has(id)&&Object.hasOwn(stats,id)&&Number.isFinite(stats[id])?confirmed:unconfirmed).push({id,amount:value.amount});
 }
 const round=n=>Math.round(n*100)/100;
 return {charged_campaigns:billed.length,charged_confirmed:confirmed.length,charged_pending:unconfirmed.length,
  charged_pending_rub:round(unconfirmed.reduce((s,v)=>s+v.amount,0)),charged_pending_ids:unconfirmed.map(v=>v.id).slice(0,50),
  statistical_confirmed_total:round(ids.filter(id=>!pending.has(id)&&!skip.has(id)&&Object.hasOwn(stats,id)&&Number.isFinite(stats[id])).reduce((s,id)=>s+stats[id],0))};
}


// The current status and dated spend/activity are selection signals, never
// proof of a zero for other campaigns. Late conversions on paused/ended
// campaigns remain in the durable background queue.
export function advertisingPriorityIds(groups,ledger,recentIds,from){
 const priority=new Set((recentIds??[]).filter(id=>Number.isSafeInteger(id)&&id>0));
 const recentFrom=shift(from,-21);
 for(const group of groups){
  for(const entry of group.advert_list??[]){
   const id=Number(entry.advertId);
   if(!Number.isSafeInteger(id)||id<=0)continue;
   const changed=typeof entry.changeTime==="string"&&Number.isFinite(Date.parse(entry.changeTime))?entry.changeTime.slice(0,10):null;
   if(Number(group.status)===9||changed&&valid(changed)&&changed>=recentFrom)priority.add(id);
  }
 }
 for(const [id,charge] of Object.entries(ledger?.charges??{}))if(charge.events>0)priority.add(Number(id));
 return priority;
}
export function splitAdvertisingPending(ids,next,deferred,excluded,priorityIds){
 const skip=new Set(excluded),pending=[...new Set([...ids.slice(next),...deferred])].filter(id=>!skip.has(id));
 return {priority:pending.filter(id=>priorityIds.has(id)),background:pending.filter(id=>!priorityIds.has(id))};
}
export function focusedAdvertisingRetry(pending,retryAfter,backgroundNext,now){
 const chosen=pending.priority.length?pending.priority:pending.background;
 if(!chosen.length)return undefined;
 const earliest=Math.min(...chosen.map(id=>Math.max(now,retryAfter[id]??0)));
 const due=pending.priority.length?earliest:Math.max(earliest,backgroundNext??0);
 return due>now?new Date(due).toISOString():undefined;
}


// A scheduled day can be operationally accepted with a warning only from
// its exact, fresh, persisted billing checkpoint. This is not a full daily
// advertising snapshot and never authorizes financial allocation.
export function dailyAdvertisingBillingEvidence(progress,day,now=Date.now()){
 return billingEvidence(progress,day,now,3600000);
}

function billingEvidence(progress,day,now,maxAge){
 if(!progress||progress.from!==day||progress.to!==day||!valid(day))return null;
 const at=Date.parse(progress.ledger_at??""),closed=Date.parse(shift(day,1)+"T00:00:00+03:00");
 if(!Number.isFinite(at)||at<closed||at>now||now-at>maxAge)return null;
 const {ledger,ids,next,deferred,excluded,stats}=progress;
 if(!ledger||!ledger.charges||typeof ledger.charges!=="object"||Array.isArray(ledger.charges)||
  !Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||!ids.every(id=>Number.isSafeInteger(id)&&id>0)||
  !Number.isSafeInteger(next)||next<0||next>ids.length||!Array.isArray(deferred)||!Array.isArray(excluded)||
  ![...deferred,...excluded].every(id=>ids.includes(id))||!stats||typeof stats!=="object"||Array.isArray(stats))return null;
 const entries=Object.entries(ledger.charges);
 if(!Number.isSafeInteger(ledger.events)||ledger.events<0||!Number.isFinite(ledger.total)||
  entries.some(([id,v])=>!/^\d+$/.test(id)||!Number.isSafeInteger(Number(id))||Number(id)<=0||!v||
   !Number.isSafeInteger(v.events)||v.events<=0||!Number.isFinite(v.amount)))return null;
 if(entries.reduce((s,[,v])=>s+v.events,0)!==ledger.events||
  Math.abs(entries.reduce((s,[,v])=>s+v.amount,0)-ledger.total)>0.01)return null;
 const scope=advertisingBillingScope(ledger,stats,ids,deferred,excluded,next);
 const pending=splitAdvertisingPending(ids,next,deferred,excluded,new Set());
 const billedIds=entries.map(([id])=>Number(id));
 // A zero/missing SKU report is not enough to waive the actual expense.
 const positiveRows=entries.every(([id,v])=>v.amount<=0||Number(stats[id])>0);
 const accepted=scope.charged_campaigns>0&&scope.charged_pending===0&&positiveRows&&
  Number.isSafeInteger(progress.rows_saved)&&progress.rows_saved>0&&scope.statistical_confirmed_total>0;
 return {state:accepted?"billing_verified":"incomplete",day,billed_campaigns:scope.charged_campaigns,
  billed_confirmed:scope.charged_confirmed,pending_campaigns:pending.background.length,billed_ids:billedIds};
}

// A historical receipt proves only the charged campaigns at the last successful
// post-close check. WB billing and performance can have different posting dates.
export function billedSkuDays(days,states,rows,now=Date.now(),issues=new Map()){
 const byKey=new Map(states.map(s=>[s.sync_key,s]));
 const byDay=new Map(),verified=new Set();
 for(const row of rows){
  if(!byDay.has(row.snapshot_day))byDay.set(row.snapshot_day,[]);
  byDay.get(row.snapshot_day).push(row);
 }
 for(const day of days){
  const state=byKey.get(advertisingWindowKey(day,day));
  if(!["partial","complete"].includes(state?.stage))continue;
  let p;
  try{p=JSON.parse(state.last_message);}catch{continue;}
  issues.set(day,{reason:"ledger",ids:[]});
  const check=p?.ledger_check;
  if(!check||check.rejected!==0||check.accepted!==p.ledger?.events||
    check.at!==p.ledger_at||!["OK","MATCHED_DAY","MATCHED_BOUNDARY"].includes(check.reason))continue;
  const evidence=billingEvidence(p,day,now,Infinity);
  if(evidence?.state!=="billing_verified"){
   if(evidence)issues.set(day,{reason:"campaign",ids:evidence.billed_ids.filter(id=>!(p.stats[id]>0)||p.excluded.includes(id)||p.deferred.includes(id))});
   continue;
  }
  const billed=new Set(evidence.billed_ids),seen=new Set(),totals=new Map();
  let invalid=false;
  for(const row of byDay.get(day)??[]){
   const id=Number(row.campaign_id),sku=Number(row.nm_id),key=id+"|"+sku;
   if(!billed.has(id))continue;
   const amount=Number(row.spend);
   if(!Number.isSafeInteger(sku)||sku<=0||seen.has(key)||row.spend==null||
     !Number.isFinite(amount)||amount<0){invalid=true;break;}
   seen.add(key);
   totals.set(id,(totals.get(id)??0)+amount);
  }
  const disputed=evidence.billed_ids.filter(id=>!(totals.get(id)>0)||
    Math.round(totals.get(id)*100)!==Math.round(p.stats[id]*100));
  if(invalid||disputed.length){
   issues.set(day,{reason:"sku",ids:invalid?evidence.billed_ids:disputed});
  }else{
   issues.delete(day);
   verified.add(day);
  }
 }
 return verified;
}
