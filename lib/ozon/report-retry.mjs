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
