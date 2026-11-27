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
