// Normalized metadata only. Never copy provider bodies, URLs, headers or secrets.
export const diagnosticCodes=["CURSOR_EXPIRED","AUTH","RATE_LIMIT","EMPTY_RESPONSE","BUSY","TLS","NETWORK","DATABASE","UNCONFIRMED","WB_EMPTY_RESPONSE","WB_INVALID_RESPONSE","PROVIDER_HTTP","REPORT_REJECTED","REPORT_ID_MISSING","REPORT_GENERATION_FAILED","REPORT_DOWNLOAD_FAILED","REPORT_PARSE_FAILED","REPORT_QUEUE_FAILED","REPORT_NOT_FOUND","REPORT_NOT_READY","REPORT_RECONCILIATION"];
export const providerPaths=["/v1/analytics/stocks","/v1/finance/accrual/by-day","/v3/supply-order/get","/v1/supply-order/bundle","/api/client/token","/adv/v3/fullstats","/api/advert/v4/fullstats","/v3/supply-order/list","/v3/posting/fbo/list","/api/client/statistics/report","/api/client/statistics/{UUID}","/api/client/statistics/expense/json","/api/client/statistics/products/sku","/api/client/statistics","/api/client/campaign","/adv/v1/promotion/count","/api/finance/v1/sales-reports/list","/api/finance/v1/sales-reports/detailed","/api/advert/v2/adverts","/api/advert/v3/adverts","/adv/v1/upd","/v3/product/info/list","/v2/campaigns/{campaignId}","/v2/reports/info/{reportId}","/v2/reports/boost-consolidated/generate","/v2/reports/shows-boost/generate"];
const isDay=s=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const safeId=s=>typeof s==="string"&&(/^[0-9]{1,24}$/.test(s)||/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))?s:null;
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000?n:null;
export function safeStackFrames(error){
  if(!(error instanceof Error)||!error.stack)return [];
  return error.stack.split("\n").slice(1,20).flatMap(line=>{
    const m=line.match(/(?:\.next\/server\/|app\/|lib\/)[a-zA-Z0-9_./[\]-]+:\d+:\d+/);
    return m?[m[0].slice(0,200)]:[];
  });
}
export function decodeWbStatsResponse(httpStatus,text){
  if(httpStatus===204||!text.trim())return {httpStatus,empty:true,invalid:false,body:null};
  try{const body=JSON.parse(text);return {httpStatus,empty:body===null,invalid:false,body};}
  catch{return {httpStatus,empty:false,invalid:true,body:null};}
}
export function safeDiagnosticContext(x){
  const v=x&&typeof x==="object"?x:{};
  return {report_day:isDay(v.report_day)?v.report_day:null,report_from:isDay(v.report_from)?v.report_from:isDay(v.window_from)?v.window_from:null,report_to:isDay(v.report_to)?v.report_to:isDay(v.window_to)?v.window_to:null,
    report_kind:["sales","shows"].includes(v.report_kind)?v.report_kind:null,report_id:safeId(v.report_id),report_retry_at:typeof v.report_retry_at==="string"&&Number.isFinite(Date.parse(v.report_retry_at))?new Date(v.report_retry_at).toISOString():null,
    provider_sub_status:["NO_DATA","TOO_LARGE","RESOURCE_NOT_FOUND","NOT_STARTED","IN_PROGRESS","ERROR","FAILED","TIMEOUT","CANCEL"].includes(v.provider_sub_status)?v.provider_sub_status:null,
    phase:["queue","generate","poll","download","parse","publish","waiting","partial","invalid_response","cooldown","requested","idle","saved"].includes(v.phase??v.status)?v.phase??v.status:null,
    failed_reports:count(v.failed_reports),complete_reports:count(v.complete_reports),total_reports:count(v.total_reports),processed:count(v.processed),total:count(v.total),unconfirmed:count(v.unconfirmed),
    component:["mapping","transit","crossdock"].includes(v.component??v.performed_component)?v.component??v.performed_component:null,pages:count(v.pages??v.pages_processed),bundle_pages:count(v.bundle_pages),finance_phase:["list","detail","publish"].includes(v.finance_phase)?v.finance_phase:null,rows_saved:count(v.rowsSaved??v.rows_saved),report_count:count(v.report_count),missing_reports:count(v.missing_reports),differences:count(v.differences),uncompared:count(v.uncompared),missing_report_days:Array.isArray(v.missing_report_days)?v.missing_report_days.filter(isDay).slice(0,62):[],
    campaign_ids:Array.isArray(v.campaign_ids)?v.campaign_ids.filter(n=>Number.isSafeInteger(n)&&n>0).slice(0,50):[],
    stack:Array.isArray(v.stack)?v.stack.filter(s=>typeof s==="string"&&/^(?:\.next\/server\/|app\/|lib\/)[a-zA-Z0-9_./[\]-]{1,160}:\d+:\d+$/.test(s)).slice(0,15):[]};
}
export function diagnosticFacts(body){
  const messages=[],codes=[],nodes=[];
  const walk=(x,depth=0)=>{
    if(!x||typeof x!=="object"||depth>5)return;
    nodes.push(x);
    for(const k of ["error","detail","message","last_error","phase","code","reason","replenishment_error","report_error"]){
      if(typeof x[k]==="string")messages.push(x[k].slice(0,1200));
    }
    for(const k of ["provider_http_status","http_status","httpStatus","status"]){
      if(Number.isInteger(x[k])&&(x[k]===204||x[k]>=400&&x[k]<=599))codes.push(x[k]);
    }
    for(const k of ["finance","auxiliary","advertising","storage","orders","mapping","transit","crossdock","results","daily_sku","dataSync","result","replenishment","body","steps","products","stocks","sales","sales_daily"])walk(x[k],depth+1);
  };
  walk(body);
  const s=messages.join(" ");
  for(const m of s.matchAll(/\b(?:HTTP|status)\s*[:=]?\s*(204|[45]\d\d)\b/gi))codes.push(Number(m[1]));
  const explicit=nodes.find(x=>diagnosticCodes.includes(x.diagnostic_code));
  const path=providerPaths.includes(explicit?.provider_path)?explicit.provider_path:providerPaths.find(p=>s.includes(p))??null;
  const cat=explicit?.diagnostic_code??(/daily accruals token is expired/i.test(s)?"CURSOR_EXPIRED":
    codes.includes(401)||codes.includes(403)||/auth_failed/i.test(s)?"AUTH":
    codes.includes(429)||codes.includes(420)||/ozon_global_quota|rate.limit|too many requests/i.test(s)?"RATE_LIMIT":
    codes.includes(204)||/WB_EMPTY_204/i.test(s)?"EMPTY_RESPONSE":
    /SYNC_BUSY/i.test(s)?"BUSY":
    /UNABLE_TO_GET_ISSUER_CERT_LOCALLY|certificate/i.test(s)?"TLS":
    /fetch failed|ECONNRESET|ENOTFOUND|timeout|сетев/i.test(s)?"NETWORK":
    /supabase|postgres|database|баз[аы] данных/i.test(s)?"DATABASE":"UNCONFIRMED");
  const actual=explicit?.provider_http_status;
  const providerStatus=explicit&&actual===null?null:Number.isInteger(actual)&&actual>=100&&actual<=599?actual:cat==="CURSOR_EXPIRED"?400:cat==="AUTH"?(codes.includes(403)?403:codes.includes(401)?401:null):cat==="RATE_LIMIT"?(codes.includes(420)?420:codes.includes(429)?429:null):cat==="EMPTY_RESPONSE"?204:codes[0]??null;
  return {category:cat,providerStatus,providerPath:path,context:safeDiagnosticContext({...body,...explicit})};
}
export function diagnosticLabel(f){
  const labels={CURSOR_EXPIRED:"Истёк курсор начислений",AUTH:"Ошибка авторизации или прав доступа",RATE_LIMIT:"Ожидание лимита запросов",EMPTY_RESPONSE:"Пустой ответ: данные не подтверждены",WB_EMPTY_RESPONSE:"Пустой ответ WB: кампании ожидают подтверждения",WB_INVALID_RESPONSE:"WB вернул некорректный формат статистики",BUSY:"Обновление уже выполняется",TLS:"Ошибка сертификата",NETWORK:"Ошибка соединения",DATABASE:"Ошибка чтения или записи базы данных",PROVIDER_HTTP:"Внешний сервис отклонил запрос",REPORT_REJECTED:"Яндекс отклонил генерацию отчёта",REPORT_ID_MISSING:"Яндекс не вернул идентификатор отчёта",REPORT_GENERATION_FAILED:"Маркетплейс не сформировал отчёт",REPORT_NOT_READY:"Отчёт ещё не опубликован маркетплейсом",REPORT_RECONCILIATION:"Контрольные суммы отчёта не совпали",REPORT_DOWNLOAD_FAILED:"Не удалось скачать отчёт",REPORT_PARSE_FAILED:"Не удалось обработать файл отчёта",REPORT_QUEUE_FAILED:"В очереди есть ошибочные отчёты",REPORT_NOT_FOUND:"Идентификатор отчёта больше недоступен",UNCONFIRMED:"Результат не подтверждён"};
  return (labels[f.category]??labels.UNCONFIRMED)+(f.providerStatus?" (HTTP "+f.providerStatus+")":"");
}
