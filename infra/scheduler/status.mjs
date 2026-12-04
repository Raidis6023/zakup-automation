import { diagnosticFacts, diagnosticLabel } from "./diagnostics.mjs";
import { workerKey, localMinute, minuteKey } from "./schedule.mjs";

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
  ["wildberries","/api/agents/wb-finance-cron","Финансовые отчёты, заказы, реклама и хранение"],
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
  if (route!=="/api/agents/yandex-finance-campaigns-cron" || !Number.isSafeInteger(count) || count<1) return null;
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
  if (status === 429 || (status === 409 && Date.parse(body?.retryAt) > Date.now())) {
    return waiting("Пауза между запросами");
  }
  if (!body || typeof body!=="object") return failed("Ответ не подтверждён");
  const key=workerKey(path);
  if (key==="/api/yandex/daily-sync" && (body.ok!==true||!httpOk)) {
    const labels={products:"товары",stocks:"остатки",sales:"продажи",sales_daily:"суточные продажи"};
    return failed((labels[body.failed_step]??"синхронизация")+" (HTTP "+status+")");
  }
  const grouped=(key==="/api/agents/wb-finance-cron" && body.finance && body.auxiliary);
  const facts=diagnosticFacts(body);
  if (!grouped && (body.ok===false || !httpOk)) {
    if(["RATE_LIMIT","EMPTY_RESPONSE","WB_EMPTY_RESPONSE","BUSY"].includes(facts.category))return waiting(diagnosticLabel(facts));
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
          : !["complete","fresh"].includes(x.status??x.state)) pending.push(label);
      }
      return errors.length?failed(errors.join(", ")):pending.length?waiting(pending.join(", ")):complete();
    }
    case "/api/agents/ozon-finance-ads":
      return body.coverage_complete===true && body.daily_sku?.ok===true ? complete() : facts.category==="AUTH"?failed(diagnosticLabel(facts)):waiting(facts.category==="UNCONFIRMED"?"Рекламные отчёты или CPC по SKU":diagnosticLabel(facts));
    case "/api/wb/daily-sync":
      return body.dataSync?.ok===true ? complete():failed("Продажи и остатки");
    case "/api/agents/wb-finance-cron": {
      const f=body.finance??{}, a=body.auxiliary??{}, bad=[], pending=[];
      if(f.ok!==true) bad.push("финансовый отчёт");
      else if(f.status!=="complete"||f.to!==targetDay||body.finance_coverage_complete!==true)pending.push("финансовый отчёт");
      if(a.orders?.ok!==true)bad.push("заказы");
      else if(a.orders.complete!==true)pending.push("заказы");
      if(a.advertising?.ok!==true){const f=diagnosticFacts(a.advertising);if(["RATE_LIMIT","EMPTY_RESPONSE","BUSY"].includes(f.category))pending.push("реклама: "+diagnosticLabel(f));else bad.push("реклама: "+diagnosticLabel(f));}
      else if(a.advertising.status!=="complete"||body.ads_coverage_complete!==true)pending.push("реклама");
      if(a.storage?.ok!==true)bad.push("хранение");
      else if(body.storage_coverage_complete!==true)pending.push("хранение");
      if (bad.length) return failed(bad.join(", ")+(pending.length?"; ожидают: "+pending.join(", "):""));
      if ((!httpOk || body.ok !== true)&&!pending.length) return failed("HTTP " + status);
      return pending.length ? waiting(pending.join(", ")) : complete();
    }
    case "/api/china/wb-operational-sales-sync": return body.complete===true&&body.dateTo===targetDay?complete():waiting("Оперативные продажи");
    case "/api/agents/wb-finance-history-cron": return body.status==="complete"?complete():waiting("Исторический отчёт");
    case "/api/agents/wb-finance-ads-cron":
      return body.advertising?.status==="complete"&&body.coverage_complete===true?complete():waiting(facts.category==="UNCONFIRMED"?"Реклама":diagnosticLabel(facts));
    case "/api/yandex/daily-sync": return body.steps?.sales_daily?.body?.ok===true?complete():failed("Суточные продажи");
    case "/api/agents/yandex-finance-cron":
      return (body.status==="ready"||body.phase==="cached")&&body.to===targetDay&&body.coverage_complete===true?complete():waiting("Финансовый отчёт ещё не опубликован");
    case "/api/agents/yandex-finance-campaigns-cron":
      return body.coverage_complete===true?complete():Number(body.failed_reports??0)>0?failed("Не сформированы рекламные отчёты: "+body.failed_reports+"; "+diagnosticLabel(facts)):waiting("Рекламные отчёты");
    default: return failed("Неизвестный этап");
  }
}
export function recoveryCandidates(jobs,status,now) {
  const m=localMinute(now);
  if(m<480||m>=1430) return [];
  // One attempt per worker per 15 minutes, after 08:00 only unfinished stages.
  // Oldest attempted first to avoid starving other marketplaces.
  return jobs.filter(j=>j.cron.kind==="daily" && workerKey(j.path)===j.path)
    .filter(j=>{const s=status.stages[j.path];return s && s.state!=="complete" && s.state!=="running" &&
      (!s.updatedAt||now.getTime()-Date.parse(s.updatedAt)>=900000);})
    .sort((a,b)=>(status.stages[a.path].updatedAt??"").localeCompare(status.stages[b.path].updatedAt??""))
    .map(job=>({job,key:minuteKey(now)}));
}
