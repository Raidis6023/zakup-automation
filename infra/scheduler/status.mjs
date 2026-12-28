import { diagnosticFacts, diagnosticLabel } from "./diagnostics.mjs";
import { workerKey, localMinute, minuteKey, marketWindow } from "./schedule.mjs";

export const MARKETPLACES = [
  { id: "ozon", label: "Ozon", start: 245, href: "/ozon" },
  { id: "wildberries", label: "WB", start: 360, href: "/wildberries" },
  { id: "yandex_market", label: "Яндекс Маркет", start: 410, href: "/yandex-market" },
];
export const STAGES = [
  ["ozon","/api/ozon/daily-sync","Продажи, остатки и расчёт FBO"],
  ["ozon","/api/agents/ozon-finance-plan","Финансовая очередь"],
  ["ozon","/api/agents/ozon-finance-cron","Финансовые операции"],
  ["ozon","/api/agents/ozon-finance-support-cron","Сопоставление SKU, товары в пути и кросс-докинг"],
  ["ozon","/api/agents/ozon-finance-ads","Реклама"],
  ["wildberries","/api/wb/daily-sync","Продажи и остатки"],
  ["wildberries","/api/agents/wb-finance-cron","Финансовые отчёты, заказы и хранение"],
  ["wildberries","/api/china/wb-operational-sales-sync","Продажи для закупа"],
  ["wildberries","/api/agents/wb-finance-history-cron","Исторические финансовые отчёты"],
  ["wildberries","/api/agents/wb-finance-ads-cron","Реклама"],
  ["yandex_market","/api/yandex/daily-sync","Товары, продажи и остатки"],
  ["yandex_market","/api/agents/yandex-finance-cron","Финансовые отчёты"],
  ["yandex_market","/api/agents/yandex-finance-campaigns-cron","Реклама"],
];
export function reportDay(now) {
  // Keep yesterday's notification visible until the new cycle starts.
  return new Date(now.getTime() + 175*60000).toISOString().slice(0,10);
}
export function createStatus(day) {
  return { day, checkedAt: null, blocked: false, quarantined: [], stages: Object.fromEntries(STAGES.map(([marketplace,path,label]) =>
    [path,{marketplace,label,state:"pending",detail:"",updatedAt:null,attempts:0}])) };
}
export function needsAttention({errors, blocked, online, overdue, recoveryClosed}) {
  return errors > 0 || blocked || (overdue && (!online || recoveryClosed));
}

// The queue's terminal state stays "complete". Only the quality of the
// imported metrics changes, so a warning must not dispatch the report again.
export function promotionWarning(route, count, sample) {
  if(!Number.isSafeInteger(count)||count<1)return null;
  if(route==="/api/agents/wb-finance-ads-cron"){
   const day=sample?.report_day,scope=sample?.daily_coverage;
   const billed=sample?.billed_campaigns,confirmed=sample?.billed_confirmed,pending=sample?.pending_campaigns;
   if(sample?.kind!=="WB_ADVERTISING_PARTIAL"||count>28||typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||
    !Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||!["full","billing_verified"].includes(scope))return null;
   if(scope==="billing_verified"&&(!Number.isSafeInteger(billed)||billed<=0||confirmed!==billed||!Number.isSafeInteger(pending)||pending<0))return null;
   return {reports:count,report_day:day,offer_id:null,row:null,kind:"WB_ADVERTISING_PARTIAL",daily_coverage:scope,
    billed_campaigns:scope==="billing_verified"?billed:null,billed_confirmed:scope==="billing_verified"?confirmed:null,pending_campaigns:scope==="billing_verified"?pending:null};
  }
  if(route==="/api/agents/ozon-finance-ads"){
   const day=sample?.report_day;
   const validDay=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
   const number=value=>Number.isSafeInteger(value)&&value>=0&&value<=100000000?value:null;
   const total=number(sample?.campaigns_total),done=number(sample?.campaigns_confirmed),pending=number(sample?.campaigns_pending),failed=number(sample?.campaigns_failed);
   if(sample?.kind!=="OZON_ADVERTISING_PARTIAL"||sample?.daily_coverage!=="cpc_verified"||count>28||!validDay(day)||number(sample?.cpc_rows)===null)return null;
   const countsValid=total!==null&&done!==null&&pending!==null&&failed!==null&&done+pending===total&&failed<=pending;
   const uuid=typeof sample?.report_id==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sample.report_id)?sample.report_id:null;
   return {reports:count,report_day:day,offer_id:null,row:null,kind:"OZON_ADVERTISING_PARTIAL",daily_coverage:"cpc_verified",cpc_rows:sample.cpc_rows,
    progress_day:validDay(sample.progress_day)?sample.progress_day:null,campaigns_total:countsValid?total:null,campaigns_confirmed:countsValid?done:null,
    campaigns_pending:countsValid?pending:null,campaigns_failed:countsValid?failed:null,
    report_id:uuid,report_from:uuid&&validDay(sample.report_from)?sample.report_from:null,report_to:uuid&&validDay(sample.report_to)?sample.report_to:null,
    report_wait_minutes:uuid?number(sample.report_wait_minutes):null};
  }
  if(route!=="/api/agents/yandex-finance-campaigns-cron")return null;
  const day=sample?.report_day;
  const offer=typeof sample?.offer_id==="string" ? sample.offer_id.replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,256) : "";
  return {
    reports:count,
    report_day:typeof day==="string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null,
    offer_id:offer || null,
    row:Number.isSafeInteger(sample?.row) && sample.row>0 ? sample.row : null,
  };
}
export function classifyResult(path, httpOk, body, targetDay, status) {
  const out=(state,detail="")=>({state,detail});
  const complete=()=>out("complete");
  const waiting=(detail="Отчёт ещё не завершён")=>out("waiting",detail);
  const failed=(detail="Запрос не завершён успешно")=>out("failed",detail);
  if(workerKey(path)==="/api/agents/ozon-finance-ads"&&body?.scheduler_v2===true){
    const cpc=body.daily_sku?.ok===true;
    const history=body.coverage_complete===true;
    const progress=body.history_progress;
    const counts=Number.isSafeInteger(progress?.campaigns_total)&&progress.campaigns_total>0&&Number.isSafeInteger(progress.campaigns_confirmed)&&Number.isSafeInteger(progress.campaigns_pending)&&progress.campaigns_confirmed+progress.campaigns_pending===progress.campaigns_total?
      "; кампании "+progress.campaigns_confirmed+"/"+progress.campaigns_total+", осталось "+progress.campaigns_pending:"";
    const age=Number.isSafeInteger(progress?.report_wait_minutes)&&progress.report_wait_minutes>=0?"; UUID ожидает "+progress.report_wait_minutes+" мин.":"";
    const detail="CPC за вчера: "+(cpc?"загружено":"не подтверждено")+"; история: "+(history?"загружена":(Number.isSafeInteger(body.history_missing_days)?"нет покрытия "+body.history_missing_days+" дн.":"не завершена"));
    const facts=diagnosticFacts(body);
    if(facts.category==="AUTH")return failed(detail+"; "+diagnosticLabel(facts));
    if(body.ozon_daily_confirmation){
      const verified=cpc&&body.ozon_daily_confirmation.day===targetDay&&body.ozon_daily_confirmation.state==="verified";
      const normal=httpOk&&body.ok===true;
      const historicalLimit=!history&&status===429&&facts.category==="RATE_LIMIT"&&Number.isFinite(Date.parse(body.retryAt));
      if(verified&&body.ozon_daily_accepted===true&&(normal||historicalLimit)){
       if(history&&normal)return complete();
       const warning=promotionWarning(workerKey(path),body.warning_reports,body.report_warning);
       if(warning?.kind==="OZON_ADVERTISING_PARTIAL"&&warning.report_day===targetDay&&warning.cpc_rows===body.ozon_daily_confirmation.rows_saved&&warning.reports===body.history_missing_days)
        return out("complete",detail+(historicalLimit?"; "+diagnosticLabel(facts):""));
      }
      if(!httpOk&&!isExpectedWait(facts.category))return failed(detail+counts+age+"; "+diagnosticLabel(facts));
    }else if(cpc&&history)return complete();
    return waiting(detail+counts+age+(facts.category==="UNCONFIRMED"?"":"; "+diagnosticLabel(facts)));
  }
  if (status === 429 || (status === 409 && Date.parse(body?.retryAt) > Date.now())) {
    return waiting(status===429?diagnosticLabel(diagnosticFacts(body)):"Ожидание разрешённого времени запроса");
  }
  if (!body || typeof body!=="object") return failed("Ответ не подтверждён");
  const key=workerKey(path);
  if (key==="/api/yandex/daily-sync" && (body.ok!==true||!httpOk)) {
    const labels={products:"товары",stocks:"остатки",sales:"продажи",sales_daily:"суточные продажи"};
    return failed((labels[body.failed_step]??"синхронизация")+" (HTTP "+status+")");
  }
  if(key==="/api/agents/wb-finance-cron"&&body.wb_components===true){
    const names=componentNames(key),name=body.performed_component,value=body.results?.[name];
    if(!names.includes(name)||!value||typeof value.ok!=="boolean")return failed("Не подтверждён результат компонента WB");
    const labels={finance:"финансы",orders:"заказы",storage:"хранение"};
    const missing=names.filter(n=>body.results?.[n]?.complete!==true);
    const f=diagnosticFacts(value);
    const detail=labels[name]+(f.category!=="UNCONFIRMED"?": "+diagnosticLabel(f):"")+(missing.length?"; не завершены: "+missing.map(n=>labels[n]).join(", "):"");
    if(value.ok!==true||!httpOk) return isExpectedWait(f.category)?waiting(detail):failed(detail);
    return missing.length?waiting(detail):complete();
  }
  const grouped=(key==="/api/agents/wb-finance-cron" && body.finance && body.auxiliary);
  const facts=diagnosticFacts(body);
  if (!grouped && (body.ok===false || !httpOk)) {
    if(["RATE_LIMIT","EMPTY_RESPONSE","WB_EMPTY_RESPONSE","BUSY"].includes(facts.category)||key==="/api/agents/yandex-finance-cron"&&facts.category==="REPORT_NOT_READY")return waiting(diagnosticLabel(facts));
    return failed(facts.category==="UNCONFIRMED"?"HTTP "+status:diagnosticLabel(facts));
  }
  if (!grouped && body.ok!==true) return failed("Успех не подтверждён");
  switch(key) {
    case "/api/ozon/daily-sync":
      return body.writes_to_database===true && body.replenishment?.succeeded===true && !body.attention_required
        ? complete() : failed("Запись данных или расчёт FBO не подтверждены");
    case "/api/agents/ozon-finance-plan": return complete();
    case "/api/agents/ozon-finance-cron":
      return body.coverage_complete===true && (body.phase==="ledger_cache_idle" || (body.phase==="import" && body.remaining_days===0)) ? complete() : waiting("Финансовая очередь не завершена");
    case "/api/agents/ozon-finance-support-cron": {
      const r=body.results??{};
      const errors=[], pending=[];
      for (const [key,label] of [["mapping","сопоставление SKU"],["transit","товары в пути"],["crossdock","кросс-докинг"]]) {
        const x=r[key];
        if(x?.ok!==true) {const f=diagnosticFacts(x);if(["RATE_LIMIT","BUSY"].includes(f.category))pending.push(label+": "+diagnosticLabel(f));else errors.push(label+": "+diagnosticLabel(f));}
        else if(key==="mapping" ? (x.more===true || Number(x.unresolved??0)>0)
          : !["complete","fresh"].includes(x.status??x.state)) pending.push(label+(Number.isSafeInteger(x.pages)?": страниц "+x.pages:""));
      }
      return errors.length?failed(errors.join(", ")):pending.length?waiting(pending.join(", ")):complete();
    }
    case "/api/agents/ozon-finance-ads":
      return body.coverage_complete===true && body.daily_sku?.ok===true ? complete() : facts.category==="AUTH"?failed(diagnosticLabel(facts)):waiting(facts.category==="UNCONFIRMED"?"Рекламные отчёты или CPC по SKU":diagnosticLabel(facts));
    case "/api/wb/daily-sync":
      return body.dataSync?.ok===true ? complete():failed("Продажи и остатки");
    case "/api/agents/wb-finance-cron": {
      const f=body.finance??{}, a=body.auxiliary??{}, bad=[], pending=[];
      const ff=diagnosticFacts(f),financeDetail="финансовый отчёт"+(ff.category!=="UNCONFIRMED"?": "+diagnosticLabel(ff):typeof f.finance_phase==="string"?" ("+f.finance_phase+")":"")+(Number.isSafeInteger(f.rowsSaved)?", строк: "+f.rowsSaved:"");
      if(f.ok!==true) {if(["RATE_LIMIT","REPORT_NOT_READY","REPORT_RECONCILIATION","BUSY"].includes(ff.category))pending.push(financeDetail);else bad.push(financeDetail);}
      else if(f.status!=="complete"||f.to!==targetDay||body.finance_coverage_complete!==true)pending.push(financeDetail);
      if(a.orders?.ok!==true)bad.push("заказы");
      else if(a.orders.complete!==true)pending.push("заказы");
      if(body.advertising_separate!==true){
        if(a.advertising?.ok!==true){const f=diagnosticFacts(a.advertising);if(["RATE_LIMIT","EMPTY_RESPONSE","BUSY"].includes(f.category))pending.push("реклама: "+diagnosticLabel(f));else bad.push("реклама: "+diagnosticLabel(f));}
        else if(a.advertising.status!=="complete"||body.ads_coverage_complete!==true)pending.push("реклама");
      }
      if(a.storage?.ok!==true)bad.push("хранение");
      else if(body.storage_coverage_complete!==true)pending.push("хранение");
      if (bad.length) return failed(bad.join(", ")+(pending.length?"; ожидают: "+pending.join(", "):""));
      if ((!httpOk || body.ok !== true)&&!pending.length) return failed("HTTP " + status);
      return pending.length ? waiting(pending.join(", ")) : complete();
    }
    case "/api/china/wb-operational-sales-sync": return body.complete===true&&body.dateTo===targetDay?complete():waiting("Оперативные продажи");
    case "/api/agents/wb-finance-history-cron": return body.status==="complete"?complete():waiting("Исторический отчёт");
    case "/api/agents/wb-finance-ads-cron": {
      if(body.advertising?.status==="complete"&&body.coverage_complete===true)return complete();
      if(body.wb_daily_accepted===true&&body.wb_daily_confirmation?.day===targetDay){
       if(body.wb_daily_confirmation.state==="full"&&body.coverage_complete===true)return complete();
       const warning=promotionWarning(key,body.warning_reports,body.report_warning);
       if(warning?.kind==="WB_ADVERTISING_PARTIAL"&&warning.report_day===targetDay&&warning.daily_coverage===body.wb_daily_confirmation.state)return complete();
      }
      const a=body.advertising??{};
      const billing=a.billing_ledger_verified===true&&Number.isSafeInteger(a.billed_campaigns)&&Number.isSafeInteger(a.billed_confirmed)?
        "Списания ("+(a.report_from===a.report_to?a.report_from:a.report_from+"–"+a.report_to)+"): кампании "+a.billed_confirmed+"/"+a.billed_campaigns+"; ":"";
      const pending=Number.isSafeInteger(a.priority_pending)&&Number.isSafeInteger(a.background_pending)?
        "Приоритет: "+a.priority_pending+"; фон: "+a.background_pending+"; ":"";
      const reason=a.ledger_check?.reason;
      const scopeDay=a.report_from&&a.report_from===a.report_to&&a.report_from!==targetDay?"Проверяется "+a.report_from+". ":"";
      const ledger=a.billing_ledger_verified===false&&reason&&reason!=="OK"?
        "Реестр WB · "+(reason==="OUTSIDE_WINDOW"?"есть списания вне дня":reason==="DAY_MISMATCH"?"суммы за день требуют сверки":facts.context?.ledger_check?.reason??"нет подтверждения")+
        (a.ledger_check?.rejected>0?" · отклонено строк "+a.ledger_check.rejected:"")+". ":"";
      const stats=Number.isSafeInteger(a.confirmed_campaigns)&&Number.isSafeInteger(a.total)?
       "Кампании "+a.confirmed_campaigns+"/"+a.total+". ":"";
      return waiting((typeof body.recent_coverage_complete==="boolean"?"За вчера: "+(body.recent_coverage_complete?"загружено":"не подтверждено")+"; история: "+body.history_missing_days+" дн. без покрытия; ":"")+scopeDay+billing+stats+pending+ledger+(a.missing_reason==="CAMPAIGN_OMITTED"?"WB не вернул часть кампаний":facts.category==="UNCONFIRMED"?"Реклама":diagnosticLabel(facts)));
    }
    case "/api/yandex/daily-sync": return body.steps?.sales_daily?.body?.ok===true?complete():failed("Суточные продажи");
    case "/api/agents/yandex-finance-cron":
      return (body.status==="ready"||body.phase==="cached")&&body.to===targetDay&&body.coverage_complete===true?complete():waiting(facts.category==="UNCONFIRMED"?"Финансовый отчёт ещё не опубликован":diagnosticLabel(facts));
    case "/api/agents/yandex-finance-campaigns-cron":
      return body.coverage_complete===true?complete():Number(body.failed_reports??0)>0?failed("Не сформированы рекламные отчёты: "+body.failed_reports+"; "+diagnosticLabel(facts)):waiting("Рекламные отчёты");
    default: return failed("Неизвестный этап");
  }
}
export function recoveryCandidates(jobs,status,now) {
  const m=localMinute(now);
  if(m>=1430)return [];
  if(m<480){
    const route="/api/agents/ozon-finance-support-cron",s=status.stages[route];
    if(m<270||m>=354||!s?.components||s.state==="complete"||s.state==="running"||!supportNext(s,now.getTime())||now.getTime()-Date.parse(s.updatedAt)<60000)return [];
    return jobs.filter(j=>j.path===route&&j.cron.kind==="daily").map(job=>({job,key:minuteKey(now)}));
  }
  // One attempt per worker per 15 minutes, after 08:00 only unfinished stages.
  // Oldest attempted first to avoid starving other marketplaces.
  return jobs.filter(j=>j.cron.kind==="daily" && workerKey(j.path)===j.path)
    .filter(j=>{const s=status.stages[j.path];return s && s.state!=="complete" && s.state!=="running" &&
      (!s.updatedAt||now.getTime()-Date.parse(s.updatedAt)>=900000);})
    .sort((a,b)=>(status.stages[a.path].updatedAt??"").localeCompare(status.stages[b.path].updatedAt??""))
    .map(job=>({job,key:minuteKey(now)}));
}


const supportNames=["mapping","transit","crossdock"];
const wbCoreNames=["finance","orders","storage"];
export function componentNames(route){return route==="/api/agents/wb-finance-cron"?wbCoreNames:route==="/api/agents/ozon-finance-support-cron"?supportNames:[];}
export function isExpectedWait(category){return ["RATE_LIMIT","REPORT_NOT_READY","REPORT_RECONCILIATION","BUSY","EMPTY_RESPONSE","WB_EMPTY_RESPONSE"].includes(category);}
function namesFor(route){return route?componentNames(route):supportNames;}
export function supportNext(stage,now,route){
 const names=namesFor(route);
 const start=(names.indexOf(stage?.lastComponent)+1)%names.length;
 for(let i=0;i<names.length;i++){
  const name=names[(start+i)%names.length],part=stage?.components?.[name];
  if(part?.complete!==true&&!(Date.parse(part?.retryAt)>now))return name;
 }
 return null;
}
export function supportCompleted(stage,route){return namesFor(route).filter(name=>stage?.components?.[name]?.complete===true);}
export function componentResult(body,now,route){
 const name=body?.performed_component;
 if(!namesFor(route).includes(name))return null;
 const value=body?.results?.[name];
 if(!value||typeof value.ok!=="boolean")return null;
 const complete=value.ok===true&&(route==="/api/agents/wb-finance-cron"?value.complete===true:name==="mapping"?value.more!==true&&!(Number(value.unresolved??0)>0):["complete","fresh"].includes(value.status??value.state));
 const next=Date.parse(value.retryAt??value.report_retry_at);
 const facts=diagnosticFacts(value);
 const state=complete?"complete":value.ok!==true&&!isExpectedWait(facts.category)?"failed":"waiting";
 return {name,complete,state,retryAt:!complete&&next>now?new Date(next).toISOString():null};
}
export function applyComponentResult(stage,part,route){
 if(!part||!namesFor(route).includes(part.name)||typeof part.complete!=="boolean"||!["complete","failed","waiting"].includes(part.state)||part.complete!==(part.state==="complete"))return false;
 const retryAt=typeof part.retryAt==="string"&&Number.isFinite(Date.parse(part.retryAt))?new Date(part.retryAt).toISOString():null;
 stage.components={...stage.components,[part.name]:{complete:part.complete,state:part.state,retryAt:part.complete?null:retryAt}};
 stage.lastComponent=part.name;
 return true;
}
export function supportUpdate(stage,body,now,route){
 return applyComponentResult(stage,componentResult(body,now,route),route);
}
export function supportRetryAt(stage,now,route){
 if(supportNext(stage,now,route))return null;
 const due=namesFor(route).filter(n=>stage.components?.[n]?.complete!==true).map(n=>Date.parse(stage.components?.[n]?.retryAt)).filter(n=>n>now);
 return due.length?new Date(Math.min(...due)).toISOString():null;
}
export function componentSummary(stage,route){
 const names=componentNames(route);
 if(!names.length)return null;
 const labels={finance:"финансы",orders:"заказы",storage:"хранение",mapping:"SKU",transit:"товары в пути",crossdock:"кросс-докинг"};
 const failed=names.filter(n=>stage.components?.[n]?.state==="failed");
 const pending=names.filter(n=>stage.components?.[n]?.complete!==true);
 return {state:failed.length?"failed":pending.length?"waiting":"complete",detail:(failed.length?"Ошибки: "+failed.map(n=>labels[n]).join(", ")+"; ":"")+(pending.length?"Ожидают: "+pending.map(n=>labels[n]).join(", "):"")};
}

// A persisted no-progress counter, separate from provider cooldowns.
const progressFields=["finance_phase","finance_job_id","report_count","processed","total","unconfirmed","rows_saved","rowsSaved","pages","pages_processed","bundle_pages","remaining_days","completed_days","pages_completed","reports_processed","received","rows","complete_reports","failed_reports","total_reports","history_missing_days","records_saved","campaigns","confirmed_campaigns","excluded_campaigns","priority_pending","background_pending","billed_campaigns","billed_confirmed","billed_pending","sku_day_rows","report_id","remote_task_id","uuid","report_day","report_from","report_to","period","coverage_complete","recent_coverage_complete","finance_coverage_complete","storage_coverage_complete","phase","status"];
function progressValue(body,depth=0){
 if(!body||typeof body!=="object"||depth>3)return null;
 const value={};
 for(const k of progressFields){
  const v=body[k];
  if(typeof v==="number"&&Number.isFinite(v)||typeof v==="boolean"||typeof v==="string"&&v.length<=80&&/^[a-zA-Z0-9_:. +–-]+$/.test(v))value[k]=v;
 }
 for(const k of ["finance","auxiliary","advertising","storage","orders","daily_sku","results","mapping","transit","crossdock","last"]){
  const sub=progressValue(body[k],depth+1);
  if(sub&&Object.keys(sub).length)value[k]=sub;
 }
 return value;
}
const ymFinance="/api/agents/yandex-finance-cron";
const yandexAds="/api/agents/yandex-finance-campaigns-cron";
const advertisingRoutes=["/api/agents/ozon-finance-ads","/api/agents/wb-finance-ads-cron"];
export function advertisingRetryManaged(route,body,state,now){
 return advertisingRoutes.includes(route)&&state==="waiting"&&
 [body?.retryAt,body?.report_retry_at,body?.advertising?.retryAt].some(value=>Date.parse(value)>now);
}
// Older journals stored a separate synthetic penalty. Its removal for
// WB's explicitly managed empty response does not touch the actual
// stage deadline or the provider's durable rate/campaign guards.
export function restoreAdvertisingStage(route,stage){
 // Resume once for journals completed before the independent CPC review existed.
 if(route===advertisingRoutes[0]&&stage.state==="complete"&&!stage.warning&&!stage.cpcReviewVersion&&
    stage.attempts>0&&Number.isFinite(Date.parse(stage.updatedAt))){
   stage.state="pending";
   stage.cpcReviewVersion=1;
 }
 // Recheck legacy history waits after a restart. The worker enforces its
 // own lease, provider deadlines and per-task delays before any external call.
 if(route===advertisingRoutes[0]&&stage.retryScope==="history"&&
    stage.warning?.kind==="OZON_ADVERTISING_PARTIAL"&&!stage.warning.report_id&&
    Date.parse(stage.retryAt)>Date.now()+300000)stage.retryAt=new Date(Date.now()+60000).toISOString();
 if(route===yandexAds&&advertisingBackgroundStage(route,stage)&&!stage.retryAt)stage.retryAt=new Date(0).toISOString();
 if(route!==advertisingRoutes[1]||!Number.isFinite(Date.parse(stage?.retryAt)))return;
 let category;
 try{category=JSON.parse(stage.retryPolicy?.signature??"null")?.[0];}catch{}
 if(category==="WB_EMPTY_RESPONSE"||category==="WB_INVALID_RESPONSE")stage.retryPolicy=null;
}
export function wbBackgroundStage(route,stage){
 return route===advertisingRoutes[1]&&stage?.state==="complete"&&(stage.wbArchivePending===true||promotionWarning(route,stage.warning?.reports,stage.warning)?.kind==="WB_ADVERTISING_PARTIAL");
}
export function wbBackgroundDue(route,stage,now){
 return wbBackgroundStage(route,stage)&&Number.isFinite(Date.parse(stage.retryAt))&&Date.parse(stage.retryAt)<=now;
}
export function wbBackgroundDeadline(now,...deadlines){
 // Explicit WB deadlines come from the shared fullstats reservation.
 // Keep the old fallback when no deadline was supplied.
 const planned=deadlines.some(value=>Date.parse(value)>now);
 return maxRetryAt(new Date(now+(planned?21000:900000)).toISOString(),...deadlines);
}
export function wbDailyInvalidated(body,targetDay){
 return body?.wb_daily_confirmation?.day===targetDay&&body.wb_daily_confirmation.state==="incomplete";
}
export function advertisingBackgroundRoute(route){return route===ymFinance||route===yandexAds||advertisingRoutes.includes(route);}
export function advertisingBackgroundStage(route,stage){
 if(route===ymFinance)return stage?.state==="complete"&&stage.financeHistoryPending===true;
 if(route===yandexAds)return stage?.state==="complete"&&!!promotionWarning(route,stage.warning?.reports,stage.warning)?.report_day;
 return wbBackgroundStage(route,stage)||route===advertisingRoutes[0]&&stage?.state==="complete"&&promotionWarning(route,stage.warning?.reports,stage.warning)?.kind==="OZON_ADVERTISING_PARTIAL";
}
export function advertisingBackgroundDue(route,stage,now){
 return advertisingBackgroundStage(route,stage)&&Number.isFinite(Date.parse(stage.retryAt))&&Date.parse(stage.retryAt)<=now;
}
export function advertisingBackgroundDeadline(route,now,...deadlines){
 // A live Ozon UUID already has an explicit polling deadline. Keep all
 // longer provider cooldowns and the conservative fallback for idle jobs.
 if(route===ymFinance||route===yandexAds)return maxRetryAt(new Date(now+180000).toISOString(),...deadlines);
 const planned=deadlines.some(value=>Date.parse(value)>now);
 return route===advertisingRoutes[0]?maxRetryAt(new Date(now+(planned?120000:300000)).toISOString(),...deadlines):wbBackgroundDeadline(now,...deadlines);
}
export function advertisingDailyInvalidated(route,body,targetDay){
 if(route===ymFinance)return body?.daily_missing===true;
 if(route===advertisingRoutes[1])return wbDailyInvalidated(body,targetDay);
 return route===advertisingRoutes[0]&&(diagnosticFacts(body).category==="AUTH"||
  body?.ozon_daily_confirmation?.day===targetDay&&body.ozon_daily_confirmation.state==="incomplete");
}
export function recoveryInterval(route,stage,now){
 if(componentNames(route).length&&stage?.components&&supportNext(stage,now,route))return 60000;
 if((advertisingRoutes.includes(route)||route==="/api/agents/yandex-finance-cron")&&Number.isFinite(Date.parse(stage?.retryAt))&&stage?.state==="waiting")return 60000;
 return 900000;
}
export function retryPolicy(previous,body,state,now,category,route=undefined){
 if(state==="complete")return null;
 const signature=JSON.stringify([category,progressValue(body)]);
 const same=previous?.signature===signature;
 const recent=[...(Array.isArray(previous?.recent)?previous.recent:previous?.signature?[previous.signature]:[]),signature].slice(-8);
 const unchanged=Math.max(same?Math.min(100,(previous.unchanged??0)+1):1,recent.filter(x=>x===signature).length);
 const providerWait=["RATE_LIMIT","REPORT_NOT_READY","REPORT_RECONCILIATION","BUSY"].includes(category)&&Date.parse(body?.retryAt??body?.report_retry_at??body?.finance?.retryAt??body?.advertising?.retryAt)>now;
 const managed=category!=="AUTH"&&advertisingRetryManaged(route,body,state,now);
 const minutes=providerWait||managed?0:category==="AUTH"?360:unchanged>=6?360:unchanged>=3?120:0;
 return {signature,recent,unchanged,nextAt:minutes?new Date(now+minutes*60000).toISOString():null,
  deferred:minutes>0,lastProgressAt:same?(previous.lastProgressAt??new Date(now).toISOString()):new Date(now).toISOString()};
}
export function maxRetryAt(...values){
 const times=values.map(v=>Date.parse(v)).filter(Number.isFinite);
 return times.length?new Date(Math.max(...times)).toISOString():null;
}


// Recovery is independent of other marketplaces' morning blocks.
export function parallelRecoveryCandidates(jobs,status,now){
 const m=localMinute(now);
 if(m>=1430||m>=474&&m<480)return [];
 return jobs.filter(j=>j.cron.kind==="daily"&&workerKey(j.path)===j.path)
  .filter(j=>{
   const s=status.stages[j.path],slot=(j.cron.hour*60+j.cron.minute+420)%1440;
   if(!s||s.state==="running"||m<marketWindow(j.path).start||m<slot)return false;
   if(s.state==="complete")return advertisingBackgroundDue(j.path,s,now.getTime());
   if(m<480&&!s.updatedAt)return false;
   const gap=recoveryInterval(j.path,s,now.getTime());
   return !s.updatedAt||now.getTime()-Date.parse(s.updatedAt)>=gap;
  }).sort((a,b)=>(status.stages[a.path].updatedAt??"").localeCompare(status.stages[b.path].updatedAt??""))
  .map(job=>({job,key:minuteKey(now)}));
}

// Drop only the artificial no-progress penalty from the old generic 503
// after a release. Never erase a persisted worker/provider deadline.
export function restoreYandexFinanceStage(route,stage){
 if(route!=="/api/agents/yandex-finance-cron"||stage?.state!=="failed")return;
 let category;try{category=JSON.parse(stage.retryPolicy?.signature??"null")?.[0];}catch{}
 if(category==="UNCONFIRMED")stage.retryPolicy=null;
}
