const prefix="PANDA_OZON_REPORT_RETRY_V1:";
const jobPrefix="PANDA_OZON_REPORT_WAIT:";
export function reportRetry(value){
 if(typeof value!=="string"||!value.startsWith(prefix))return null;
 try{const x=JSON.parse(value.slice(prefix.length));if(Number.isSafeInteger(x.count)&&x.count>0&&Number.isFinite(Date.parse(x.retryAt)))return x;}catch{}
 return null;
}
export function nextReportRetry(previous,uuid,reason,now=Date.now()){
 const count=Math.min(100,(reportRetry(previous)?.count??0)+1);
 const minutes=count===1?15:count===2?60:count===3?180:count===4?360:1440;
 const retryAt=new Date(now+minutes*60000).toISOString();
 return {retryAt,value:prefix+JSON.stringify({count,retryAt,uuid,reason})};
}
export function reportState(state){
 if(["NOT_STARTED","IN_PROGRESS","PENDING","RUNNING","WAITING"].includes(state))return "poll";
 if(["ERROR","FAILED","TIMEOUT","CANCEL"].includes(state))return "terminal_error";
 return state==="OK"?"ready":"unknown";
}
export const jobWait=retryAt=>jobPrefix+retryAt;
export const readJobWait=value=>typeof value==="string"&&value.startsWith(jobPrefix)&&Number.isFinite(Date.parse(value.slice(jobPrefix.length)))?value.slice(jobPrefix.length):null;


// Reuse only a recent CSV campaign-statistics report for exactly this
// batch and closed period. Unknown/partial scope is never a match.
export function reusableStatisticsReport(body,campaigns,from,to,now=Date.now()){
 const expected=campaigns.map(String).sort(),closed=Date.parse(to+"T00:00:00+03:00")+86400000;
 if(!Array.isArray(body?.items)||!expected.length||expected.length>10||new Set(expected).size!==expected.length||
  !Number.isFinite(closed)||closed>now)return null;
 const matches=[];
 for(const item of body.items){
  const meta=item?.meta,r=meta?.request,created=Date.parse(meta?.createdAt??"");
  if(meta?.kind!=="STATS"||!["OK","NOT_STARTED","IN_PROGRESS"].includes(meta?.state)||
   !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(meta?.UUID??"")||
   !Number.isFinite(created)||created<closed||created<now-86400000||created>now||
   r?.dateFrom!==from||r?.dateTo!==to||r?.groupBy!=="DATE"||
   (r.lang!=null&&r.lang!==""&&r.lang!=="CSV")||!Array.isArray(r.campaigns))continue;
  const ids=r.campaigns.map(String).sort();
  if(ids.length!==expected.length||ids.some((id,i)=>id!==expected[i]))continue;
  matches.push({uuid:meta.UUID,state:meta.state,created});
 }
 return matches.sort((a,b)=>Number(b.state==="OK")-Number(a.state==="OK")||b.created-a.created)[0]??null;
}


// Age belongs to the provider UUID, not to the scheduler attempt counter.
// Prefer the provider's createdAt; the persisted task request time is the
// fallback. Polling does not modify either timestamp or release the UUID.
export function liveReportPolling(requestedAt,providerCreatedAt,now=Date.now()){
 const candidates=[providerCreatedAt,requestedAt].map(v=>typeof v==="string"?Date.parse(v):typeof v==="number"?v:NaN)
  .filter(v=>Number.isFinite(v)&&v>0&&v<=now);
 const started=candidates.length?Math.min(...candidates):null;
 const age=started===null?null:Math.floor((now-started)/60000);
 const minutes=age===null?10:age<10?1:age<15?3:age<60?10:age<180?30:60;
 return {waitMinutes:age,delay:minutes*60000,requestedAt:started===null?null:new Date(started).toISOString()};
}

// The daily CPC worker writes this status only after its successful upserts.
// The operational warning does not create historical financial coverage.
export function confirmedDailyCpc(row,day,now=Date.now()){
 if(!row||!["complete","empty"].includes(row.status)||!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;
 const closed=Date.parse(day+"T00:00:00+03:00")+86400000,checked=Date.parse(row.checked_at??"");
 const count=row.rows_saved;
 if(!Number.isFinite(closed)||!Number.isFinite(checked)||checked<closed||checked>now||
  !Number.isSafeInteger(count)||count<0||(row.status==="complete"?count===0:count!==0))return null;
 return {day,state:"verified",rows_saved:count,source:"cpc_sku_current"};
}
