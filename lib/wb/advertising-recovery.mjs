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
export function readAdvertisingCharges(rows,from,to){
 if(!Array.isArray(rows))return null;
 /** @type {Record<number,{amount:number,events:number}>} */
 const charges={};const seen=new Set();let total=0;
 for(const r of rows){
  if(!r||!Number.isSafeInteger(r.updNum)||!Number.isSafeInteger(r.advertId)||r.advertId<=0||typeof r.updSum!=="number"||!Number.isFinite(r.updSum)||typeof r.updTime!=="string"||!Number.isFinite(Date.parse(r.updTime)))return null;
  const day=r.updTime.slice(0,10);
  if(!valid(day)||day<from||day>to)return null;
  const key=JSON.stringify([r.updNum,r.updTime,r.advertId,r.updSum]);
  // Never silently deduplicate conflicting or repeated billing documents.
  if(seen.has(key))return null;seen.add(key);
  const c=charges[r.advertId]??={amount:0,events:0};
  c.amount+=r.updSum;c.events++;total+=r.updSum;
 }
 return {charges,total,events:rows.length};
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
