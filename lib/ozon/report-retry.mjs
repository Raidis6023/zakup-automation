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
