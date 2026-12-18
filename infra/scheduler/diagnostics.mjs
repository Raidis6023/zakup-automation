// Normalized metadata only. Never copy provider bodies, URLs, headers or secrets.
export const diagnosticCodes=["CURSOR_EXPIRED","AUTH","RATE_LIMIT","EMPTY_RESPONSE","BUSY","TLS","NETWORK","DATABASE","UNCONFIRMED","WB_EMPTY_RESPONSE","WB_INVALID_RESPONSE","PROVIDER_HTTP","REPORT_REJECTED","REPORT_ID_MISSING","REPORT_GENERATION_FAILED","REPORT_DOWNLOAD_FAILED","REPORT_PARSE_FAILED","REPORT_QUEUE_FAILED","REPORT_NOT_FOUND","REPORT_NOT_READY","REPORT_RECONCILIATION"];
export const providerPaths=["/v1/analytics/stocks","/v1/finance/accrual/by-day","/v3/supply-order/get","/v1/supply-order/bundle","/api/client/token","/adv/v3/fullstats","/api/advert/v4/fullstats","/v3/supply-order/list","/v3/posting/fbo/list","/api/client/statistics/report","/api/client/statistics/externallist","/api/client/statistics/{UUID}","/api/client/statistics/expense/json","/api/client/statistics/campaign/product/json","/api/client/statistics/campaign/product","/api/client/statistics/products/sku","/api/client/statistics","/api/client/campaign","/adv/v1/promotion/count","/api/finance/v1/sales-reports/list","/api/finance/v1/sales-reports/detailed","/api/v1/supplier/orders","/api/v1/paid_storage","/api/v1/paid_storage/tasks/{taskId}/status","/api/v1/paid_storage/tasks/{taskId}/download","/api/advert/v2/adverts","/api/advert/v3/adverts","/adv/v1/upd","/v3/product/info/list","/v2/campaigns/{campaignId}","/v2/reports/info/{reportId}","/v2/reports/boost-consolidated/generate","/v2/reports/shows-boost/generate","/v2/reports/united-marketplace-services/generate","/v2/reports/united-orders/generate","/v1/businesses/{businessId}/orders"];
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
// The financial parser sends a typed reason, not the offending cell value
// or raw workbook text. Only canonical sheet names and known fields cross
// the diagnostic boundary (including runner -> audit route).
const ymFinanceSheets=[
 "Транзакции по заказам и товарам","Размещение товаров и услуг","Программа лояльности и отзывы",
 "Буст продаж, оплата за показы","Товарные баннеры","Полки","Буст продаж, оплата за продажи","Доставка покупателю",
 "Доставка (средняя миля)","Приём платежа","Перевод платежа","Платное хранение с 01.09.26",
 "Поставка через транзитный склад","Приём излишков на складе","Обработка заказов в СЦ или ПВЗ","Обработка заказов на складе","Хранение невыкупов и возвратов","Подписки","Реклама на Маркете"];
export function safeYandexFinanceParseReason(value){
 if(!value||typeof value!=="object"||!["MISSING_SHEET","MISSING_CONTENT","MISSING_HEADER","AMBIGUOUS_HEADER","INVALID_NUMBER","INVALID_WORKBOOK","CONFLICTING_ORDER_DATE","NEGATIVE_QUANTITY","MISSING_SERVICE_DATE","UNKNOWN_PARSE_FAILURE"].includes(value.code))return null;
 return {code:value.code,workbook:["orders","services"].includes(value.workbook)?value.workbook:null,
  sheet:ymFinanceSheets.includes(value.sheet)?value.sheet:null,
  field:["business_id","base_placement","order_id","order_date","sku","name","service_date","cost","price","quantity","status"].includes(value.field)?value.field:null,
  column:typeof value.column==="string"&&/^[A-Z]{1,3}$/.test(value.column)?value.column:null,
  row:Number.isSafeInteger(value.row)&&value.row>0&&value.row<=1048576?value.row:null,
  format:"XLSX",source_file:"lib/yandex/finance-parser.ts",
  source_function:value.code==="INVALID_WORKBOOK"&&!value.sheet?"readFinanceWorkbook":"parseWorkbooks"};
}
export function safeDiagnosticContext(x){
  const v=x&&typeof x==="object"?x:{};
  return {report_day:isDay(v.report_day)?v.report_day:null,report_from:isDay(v.report_from)?v.report_from:isDay(v.window_from)?v.window_from:null,report_to:isDay(v.report_to)?v.report_to:isDay(v.window_to)?v.window_to:null,
    report_kind:["sales","shows"].includes(v.report_kind)?v.report_kind:null,report_id:safeId(v.report_id),report_retry_at:typeof v.report_retry_at==="string"&&Number.isFinite(Date.parse(v.report_retry_at))?new Date(v.report_retry_at).toISOString():null,
    provider_sub_status:["NO_DATA","TOO_LARGE","RESOURCE_NOT_FOUND","NOT_STARTED","IN_PROGRESS","PENDING","PROCESSING","ERROR","FAILED","TIMEOUT","CANCEL"].includes(v.provider_sub_status)?v.provider_sub_status:null,
    phase:["queue","generate","poll","download","parse","publish","waiting","partial","invalid_response","cooldown","requested","idle","saved","report_requested","report_processing","ozon_global_quota","lease_or_cooldown"].includes(v.phase??v.status)?v.phase??v.status:null,
    failed_reports:count(v.failed_reports),complete_reports:count(v.complete_reports),total_reports:count(v.total_reports),processed:count(v.processed),total:count(v.total),unconfirmed:count(v.unconfirmed),
    component:["mapping","transit","crossdock","finance","orders","storage","advertising"].includes(v.component??v.performed_component)?v.component??v.performed_component:null,diagnostic_step:["finance_token","finance_job_read","finance_job_create","finance_job_lock","finance_checkpoint","finance_legacy_recovery","finance_coverage","finance_publish","finance_provider","finance_parse","finance_staging","finance_download","finance_report_poll","finance_report_generate","orders_parse","orders_read","orders_write","orders_provider","storage_read","storage_write","storage_provider","advertising_plan","handler_exception"].includes(v.diagnostic_step)?v.diagnostic_step:null,pages:count(v.pages??v.pages_processed),bundle_pages:count(v.bundle_pages),finance_phase:["list","detail","publish","services_request","services_poll","orders_request","orders_poll","order_units_pull","done"].includes(v.finance_phase)?v.finance_phase:null,
    finance_job_id:safeId(v.finance_job_id),db_error_code:typeof v.db_error_code==="string"&&/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(v.db_error_code)?v.db_error_code:null,worker_http:Number.isInteger(v.worker_http)&&v.worker_http>=100&&v.worker_http<=599?v.worker_http:null,rows_saved:count(v.rowsSaved??v.rows_saved),report_count:count(v.report_count),missing_reports:count(v.missing_reports),differences:count(v.differences),uncompared:count(v.uncompared),missing_report_days:Array.isArray(v.missing_report_days)?v.missing_report_days.filter(isDay).slice(0,62):[],
    parse_reason:safeYandexFinanceParseReason(v.parse_reason),
    missing_reason:["EMPTY_BODY","CAMPAIGN_OMITTED","INCOMPLETE_STRUCTURE","INVALID_V4","BILLED_CAMPAIGN_UNMAPPED","NONE"].includes(v.missing_reason)?v.missing_reason:null,
    confirmed_campaigns:count(v.confirmed_campaigns),excluded_campaigns:count(v.excluded_campaigns),
    history_progress_day:isDay(v.history_progress?.progress_day)?v.history_progress.progress_day:isDay(v.history_progress_day)?v.history_progress_day:null,
    history_campaigns_total:count(v.history_progress?.campaigns_total??v.history_campaigns_total),
    history_campaigns_confirmed:count(v.history_progress?.campaigns_confirmed??v.history_campaigns_confirmed),
    history_campaigns_pending:count(v.history_progress?.campaigns_pending??v.history_campaigns_pending),
    history_campaigns_failed:count(v.history_progress?.campaigns_failed??v.history_campaigns_failed),
    report_wait_minutes:count(v.report_wait_minutes??v.history_progress?.report_wait_minutes),
    report_requested_at:typeof v.report_requested_at==="string"&&Number.isFinite(Date.parse(v.report_requested_at))?new Date(v.report_requested_at).toISOString():typeof v.history_progress?.report_requested_at==="string"&&Number.isFinite(Date.parse(v.history_progress.report_requested_at))?new Date(v.history_progress.report_requested_at).toISOString():null,
    priority_campaigns:count(v.priority_campaigns),priority_pending:count(v.priority_pending),background_pending:count(v.background_pending),
    ledger_check:safeLedgerCheck(v.ledger_check),
    last_progress_at:typeof v.last_progress_at==="string"&&Number.isFinite(Date.parse(v.last_progress_at))?new Date(v.last_progress_at).toISOString():null,
    billing_ledger_verified:typeof v.billing_ledger_verified==="boolean"?v.billing_ledger_verified:null,billed_campaigns:count(v.billed_campaigns),billed_confirmed:count(v.billed_confirmed),billed_pending:count(v.billed_pending),
    campaign_ids:Array.isArray(v.campaign_ids)?v.campaign_ids.filter(n=>Number.isSafeInteger(n)&&n>0).slice(0,50):[],
    stack:Array.isArray(v.stack)?v.stack.filter(s=>typeof s==="string"&&/^(?:\.next\/server\/|app\/|lib\/)[a-zA-Z0-9_./[\]-]{1,160}:\d+:\d+$/.test(s)).slice(0,15):[]};
}
function safeLedgerCheck(v){
 const allowed=["OK","HTTP","NETWORK","TIMEOUT","BUDGET","INVALID_BODY","EMPTY_BODY","MISSING_TIME","INVALID_ROW","INVALID_TIME","INVALID_DOCUMENT","OUTSIDE_WINDOW","DUPLICATE","MATCHED_DAY","MATCHED_BOUNDARY","DAY_MISMATCH"];
 if(!v||!allowed.includes(v.reason))return null;
 const number=n=>Number.isSafeInteger(n)&&n>=0?n:null;
 return {reason:v.reason,http:number(v.http),received:number(v.received),accepted:number(v.accepted),
  rejected:number(v.rejected),outside:number(v.outside),overlap_received:number(v.overlap_received),accepted_total:Number.isFinite(v.accepted_total)?v.accepted_total:null,
  previous_received:number(v.previous_received),previous_posted_today:number(v.previous_posted_today),
  earlier:number(v.earlier),later:number(v.later),invalid_documents:number(v.invalid_documents),
  missing_documents:number(v.missing_documents),extra_documents:number(v.extra_documents),
  outside_total:Number.isFinite(v.outside_total)?v.outside_total:null,
  reasons:Object.fromEntries(allowed.filter(k=>number(v.reasons?.[k])).map(k=>[k,v.reasons[k]])),
  at:typeof v.at==="string"&&Number.isFinite(Date.parse(v.at))?new Date(v.at).toISOString():null};
}
export function diagnosticFacts(body){
  const messages=[],codes=[],nodes=[],components=new Map();
  const walk=(x,depth=0,component=null)=>{
    if(!x||typeof x!=="object"||depth>5)return;
    nodes.push(x);components.set(x,component);
    for(const k of ["error","detail","message","last_error","phase","code","reason","replenishment_error","report_error"]){
      if(typeof x[k]==="string")messages.push(x[k].slice(0,1200));
    }
    for(const k of ["provider_http_status","http_status","httpStatus","status"]){
      if(Number.isInteger(x[k])&&(x[k]===204||x[k]>=400&&x[k]<=599))codes.push(x[k]);
    }
    for(const k of ["finance","auxiliary","advertising","storage","orders","mapping","transit","crossdock","results","daily_sku","dataSync","result","replenishment","body","steps","products","stocks","sales","sales_daily"])walk(x[k],depth+1,["finance","orders","storage","advertising","mapping","transit","crossdock"].includes(k)?k:component);
  };
  walk(body);
  const s=messages.join(" ");
  for(const m of s.matchAll(/\b(?:HTTP|status)\s*[:=]?\s*(204|[45]\d\d)\b/gi))codes.push(Number(m[1]));
  const explicit=nodes.find(x=>x.ok===false&&diagnosticCodes.includes(x.diagnostic_code))??nodes.find(x=>diagnosticCodes.includes(x.diagnostic_code));
  const selected=explicit??nodes.find(x=>x.ok===false&&(typeof x.error==="string"||typeof x.finance_phase==="string"||typeof x.diagnostic_step==="string"))??nodes.find(x=>typeof x.finance_phase==="string"||typeof x.provider_path==="string")??body;
  const path=providerPaths.includes(selected?.provider_path)?selected.provider_path:providerPaths.find(p=>s.includes(p))??null;
  const cat=explicit?.diagnostic_code??(/daily accruals token is expired/i.test(s)?"CURSOR_EXPIRED":
    codes.includes(401)||codes.includes(403)||/auth_failed|(?:Missing|Не найден|не настроен)\s+WB_(?:FINANCE|READ|PROMOTION)_TOKEN/i.test(s)?"AUTH":
    codes.includes(429)||codes.includes(420)||/ozon_global_quota|rate.limit|too many requests/i.test(s)?"RATE_LIMIT":
    codes.includes(204)||/WB_EMPTY_204/i.test(s)?"EMPTY_RESPONSE":
    /SYNC_BUSY/i.test(s)?"BUSY":
    /UNABLE_TO_GET_ISSUER_CERT_LOCALLY|certificate/i.test(s)?"TLS":
    /fetch failed|ECONNRESET|ENOTFOUND|timeout|сетев/i.test(s)?"NETWORK":
    /supabase|postgres|database|баз[аы] данных|WB Finance (?:checkpoint|staging write)/i.test(s)?"DATABASE":/WB_FINANCE_(?:INVALID_|EMPTY_200|REPORT_SCOPE|ROW_OUTSIDE|DUPLICATE|CURSOR_NOT|REPEATED_REPORT_LIST)/i.test(s)?"REPORT_PARSE_FAILED":"UNCONFIRMED");
  const actual=selected?.provider_http_status;
  const providerStatus=selected&&actual===null?null:Number.isInteger(actual)&&actual>=100&&actual<=599?actual:cat==="CURSOR_EXPIRED"?400:cat==="AUTH"?(codes.includes(403)?403:codes.includes(401)?401:null):cat==="RATE_LIMIT"?(codes.includes(420)?420:codes.includes(429)?429:null):cat==="EMPTY_RESPONSE"?204:codes[0]??null;
  return {category:cat,providerStatus,providerPath:path,context:safeDiagnosticContext({...body,...selected,component:selected?.component??components.get(selected)??body?.performed_component})};
}
export function diagnosticLabel(f){
  const labels={CURSOR_EXPIRED:"Истёк курсор начислений",AUTH:"Ошибка авторизации или прав доступа",RATE_LIMIT:"Ожидание лимита запросов",EMPTY_RESPONSE:"Пустой ответ: данные не подтверждены",WB_EMPTY_RESPONSE:"Пустой ответ WB: кампании ожидают подтверждения",WB_INVALID_RESPONSE:"WB вернул некорректный формат статистики",BUSY:"Обновление уже выполняется",TLS:"Ошибка сертификата",NETWORK:"Ошибка соединения",DATABASE:"Ошибка чтения или записи базы данных",PROVIDER_HTTP:"Внешний сервис отклонил запрос",REPORT_REJECTED:"Яндекс отклонил генерацию отчёта",REPORT_ID_MISSING:"Яндекс не вернул идентификатор отчёта",REPORT_GENERATION_FAILED:"Маркетплейс не сформировал отчёт",REPORT_NOT_READY:"Отчёт ещё не опубликован маркетплейсом",REPORT_RECONCILIATION:"Контрольные суммы отчёта не совпали",REPORT_DOWNLOAD_FAILED:"Не удалось скачать отчёт",REPORT_PARSE_FAILED:"Не удалось обработать файл отчёта",REPORT_QUEUE_FAILED:"В очереди есть ошибочные отчёты",REPORT_NOT_FOUND:"Идентификатор отчёта больше недоступен",UNCONFIRMED:"Результат не подтверждён"};
  return (labels[f.category]??labels.UNCONFIRMED)+(f.providerStatus?" (HTTP "+f.providerStatus+")":"");
}
