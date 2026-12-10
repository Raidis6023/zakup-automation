// Scheduled-only, bounded diagnostics. Never forward provider response bodies,
// signed file URLs, business IDs, API keys, pagination tokens or SQL text.
import {diagnosticCodes,providerPaths,safeStackFrames,safeDiagnosticContext,safeYandexFinanceParseReason} from "@/infra/scheduler/diagnostics.mjs";
export const YM_FINANCE_ROUTE="/api/agents/yandex-finance-cron";
export function scheduledYandexFinance(req:Request){
 return req.headers.get("X-Panda-Scheduler-Engine")==="8"&&req.headers.get("X-Panda-Scheduler-Route")===YM_FINANCE_ROUTE&&
 !!req.headers.get("X-Panda-Scheduler-Attempt")&&!!process.env.CRON_SECRET&&req.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET;
}
export function financeProviderPath(path:string){
 if(path.startsWith("/v2/campaigns/"))return "/v2/campaigns/{campaignId}";
 if(path.startsWith("/v2/reports/info/"))return "/v2/reports/info/{reportId}";
 if(/^\/v1\/businesses\/[^/]+\/orders(?:\?|$)/.test(path))return "/v1/businesses/{businessId}/orders";
 const clean=path.split("?")[0];return providerPaths.includes(clean)?clean:null;
}
export const financeRetryTime=(minutes:number)=>new Date(Date.now()+minutes*60000).toISOString();
export function financeProviderRetry(response:Response,minutes:number){
 const raw=response.headers.get("retry-after"),now=Date.now();
 const at=raw&&/^\d+$/.test(raw)?now+Number(raw)*1000:Date.parse(raw??"");
 return new Date(Math.max(now+minutes*60000,Number.isFinite(at)&&at>now&&at<=8640000000000000?at:0)).toISOString();
}
export class YandexFinanceFault extends Error{
 constructor(readonly category:string,readonly providerPath:string|null=null,readonly httpStatus:number|null=null,
  readonly retryAt:string|null=null,readonly subStatus:string|null=null,readonly regenerate=false){
  super(category);
 }
}
export function financeHttpFault(path:string,response:Response,download=false){
 const http=response.status,provider=download?null:financeProviderPath(path);
 const quota=http===420||http===429,auth=!download&&(http===401||http===403);
 const missing=!download&&http===404&&provider==="/v2/reports/info/{reportId}";
 return new YandexFinanceFault(quota?"RATE_LIMIT":auth?"AUTH":missing?"REPORT_NOT_FOUND":download?"REPORT_DOWNLOAD_FAILED":"PROVIDER_HTTP",
  provider,http,financeProviderRetry(response,auth?360:missing?60:quota?3:15),null,missing);
}
const sqlState=(e:unknown)=>{const code=(e as {code?:unknown}|null)?.code;return typeof code==="string"&&/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(code)?code:null;};
const isNetwork=(e:unknown)=>{const x=e as {name?:string;message?:string;cause?:{code?:string}}|null;
 return x?.name==="TimeoutError"||x?.name==="AbortError"||/fetch failed|timeout|ECONNRESET|ENOTFOUND|ETIMEDOUT/i.test(x?.message??"")||/ECONNRESET|ENOTFOUND|ETIMEDOUT/.test(x?.cause?.code??"");};
export function financeTransportFault(e:unknown,path:string|null){
 const x=e as {message?:string;cause?:{code?:string}}|null;
 const tls=/certificate|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|CERT_HAS_EXPIRED/i.test((x?.message??"")+" "+(x?.cause?.code??""));
 return new YandexFinanceFault(tls?"TLS":"NETWORK",path,null,financeRetryTime(15));
}
const isDbStep=(step:string)=>["finance_job_read","finance_job_create","finance_job_lock","finance_checkpoint","finance_staging","finance_coverage","finance_publish","orders_write"].includes(step);
export function financeFaultDetails(e:unknown,step:string,job?:Record<string,unknown>|null,period?:{from:string;to:string}){
 const fault=e instanceof YandexFinanceFault?e:null,dbCode=sqlState(e);
 const category=fault?.category??(isDbStep(step)||dbCode?"DATABASE":step==="finance_parse"||step==="orders_parse"?"REPORT_PARSE_FAILED":step==="finance_download"?"REPORT_DOWNLOAD_FAILED":isNetwork(e)?"NETWORK":step==="finance_token"?"AUTH":"UNCONFIRMED");
 const retryAt=fault?.retryAt??financeRetryTime(category==="AUTH"?360:15);
 return {ok:false,component:"finance",diagnostic_code:category,diagnostic_step:step,
  error:"ЯМ: "+category+" ["+step+"]"+(dbCode?" ("+dbCode+")":""),
  provider_http_status:fault?.httpStatus??null,provider_path:fault?.providerPath??null,provider_sub_status:fault?.subStatus??null,
  db_error_code:dbCode,finance_job_id:job?.id??null,finance_phase:job?.phase??null,report_id:job?.report_id??null,
  report_from:job?.date_from??period?.from??null,report_to:job?.date_to??period?.to??null,
  pages:(job?.order_state as {pages?:number}|null)?.pages??null,retryAt,report_retry_at:retryAt,stack:safeStackFrames(e),
  parse_reason:step==="finance_parse"&&category==="REPORT_PARSE_FAILED"?safeYandexFinanceParseReason((e as {parseReason?:unknown}|null)?.parseReason)??safeYandexFinanceParseReason({code:"UNKNOWN_PARSE_FAILURE"}):null};
}
export function financeWait(job:Record<string,unknown>,category:string,step:string,retryAt:string,providerPath:string|null=null,http:number|null=null,subStatus:string|null=null){
 return {...job,ok:true,component:"finance",diagnostic_code:category,diagnostic_step:step,
  provider_http_status:http,provider_path:providerPath,provider_sub_status:subStatus,finance_job_id:job.id??null,
  finance_phase:job.phase??null,report_from:job.date_from??null,report_to:job.date_to??null,retryAt,report_retry_at:retryAt};
}
// Carry only known diagnostic fields through the internal POST -> cron GET
// boundary. The outer HTTP is the actual inner HTTP, not an invented 503.
export class YandexFinanceStepError extends Error{
 constructor(readonly http:number,readonly data:Record<string,unknown>){super("Finance worker returned HTTP "+http);}
}
export function financeStepDetails(error:YandexFinanceStepError,job?:Record<string,unknown>|null,period?:{from:string;to:string}){
 const d=error.data;
 const category=diagnosticCodes.includes(String(d.diagnostic_code))?String(d.diagnostic_code):
  error.http===401||error.http===403?"AUTH":error.http===420||error.http===429?"RATE_LIMIT":"UNCONFIRMED";
 const knownSteps=["finance_token","finance_job_read","finance_job_create","finance_job_lock","finance_checkpoint","finance_staging","finance_coverage","finance_publish","finance_provider","finance_parse","finance_download","finance_report_poll","finance_report_generate","orders_provider","orders_parse","orders_write"];
 const step=knownSteps.includes(String(d.diagnostic_step))?String(d.diagnostic_step):"finance_provider";
 const retry=typeof d.retryAt==="string"&&Date.parse(d.retryAt)>Date.now()?d.retryAt:financeRetryTime(category==="AUTH"?360:15);
 return {...financeFaultDetails(new YandexFinanceFault(category,providerPaths.includes(String(d.provider_path))?String(d.provider_path):null,
  typeof d.provider_http_status==="number"?d.provider_http_status:null,retry,typeof d.provider_sub_status==="string"?d.provider_sub_status:null),step,job,period),
  finance_job_id:d.finance_job_id??job?.id??null,finance_phase:d.finance_phase??job?.phase??null,report_id:d.report_id??job?.report_id??null,
  report_from:d.report_from??job?.date_from??period?.from??null,report_to:d.report_to??job?.date_to??period?.to??null,
  pages:d.pages??(job?.order_state as {pages?:number}|null)?.pages??null,db_error_code:sqlState({code:d.db_error_code}),
  worker_http:error.http,stack:safeDiagnosticContext(d).stack,
  parse_reason:step==="finance_parse"&&category==="REPORT_PARSE_FAILED"?safeYandexFinanceParseReason(d.parse_reason)??safeYandexFinanceParseReason({code:"UNKNOWN_PARSE_FAILURE"}):null};
}
