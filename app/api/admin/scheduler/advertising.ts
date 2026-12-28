import "server-only";
import {createAdminClient} from "@/lib/supabase/admin";
import {readPromotionWarning} from "@/lib/yandex/promotion-warning";
import {advertisingWindowKey,dailyAdvertisingBillingEvidence} from "@/lib/wb/advertising-recovery.mjs";
import {recoveryStart,financeDays} from "@/lib/server/november-finance-recovery";
import {shiftDay} from "@/app/admin/scheduler/model.mjs";

const time=()=>AbortSignal.timeout(3500);
const size=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
const probeLabels:Record<string,string>={
 omitted:"WB не вернул ID",empty:"Пустой ответ",invalid:"Неполные или некорректные данные",
 unbalanced:"Нет подтверждения по итогам периода",stored:"Расхождение с сохранёнными строками",
 http:"Ошибка запроса",reported:"Получены строки",balanced:"Проверено по итогам периода"
};
const reasons:Record<string,string>={
 OK:"проверен",MATCHED_DAY:"подтверждён двумя запросами",MATCHED_BOUNDARY:"сверено три запроса",DAY_MISMATCH:"не совпали списания за день",INVALID_BODY:"некорректный ответ",EMPTY_BODY:"пустой ответ",BUDGET:"отложен до следующего запуска",
 MISSING_TIME:"нет времени списания",INVALID_TIME:"неверная дата",DUPLICATE:"дубликат",
 OUTSIDE_WINDOW:"дата вне периода",INVALID_DOCUMENT:"неверный номер документа",INVALID_ROW:"ошибка в строке",
 HTTP:"ошибка API",TIMEOUT:"тайм-аут",NETWORK:"ошибка сети"
};
function ledgerDescription(d:Record<string,unknown>|undefined,verified:boolean){
 const code=typeof d?.reason==="string"?d.reason:"";
 if(!d||!Object.hasOwn(reasons,code))return verified?"проверен":"нет диагностики";
 const title=reasons[code];
 if(code==="MATCHED_DAY")return title+" · вне даты "+(size(d.outside)??"—");
 if(code==="MATCHED_BOUNDARY")return title+" · вне даты "+(size(d.outside)??"—")+
  " · на эту дату в соседнем отчёте "+(size(d.previous_posted_today)??"—");
 if(code==="DAY_MISMATCH"&&size(d.previous_received)!==null)return title+
  " · пропущено "+size(d.missing_documents)+" · лишних "+size(d.extra_documents)+" · спорных "+size(d.invalid_documents);
 return title;
}
export async function advertisingHealth(day:string){
 const db=createAdminClient();
 // These reads run only in on-demand admin diagnostics. Never return raw
 // ledgers, signed links, credentials or provider response bodies.
 const ym=async()=>{
  const {data,error}=await db.from("yandex_promotion_jobs").select("*").eq("kind","shows")
   .eq("status","complete").gte("day",recoveryStart).lte("day",day).order("day",{ascending:false}).limit(1000).abortSignal(time());
  if(error)throw error;
  return (data??[]).flatMap(job=>{
   const w=readPromotionWarning(job);
   if(!w)return [];
   return w.offers.map(o=>({day:String(job.day),offer:o.offer_id.slice(0,256),row:o.row,
    state:w.recheck?.id?"Проверяется":w.recheck?.state==="still_missing"?"Повторно нет суммы":w.recheck?"Повтор отложен":"В очереди"}));
  }).slice(0,200);
 };
 const wb=async()=>{
  const days=financeDays(shiftDay(day,-27),day);
  const {data,error}=await db.from("wb_sync_state").select("sync_key,last_message,stage")
   .in("sync_key",days.map(d=>advertisingWindowKey(d,d))).abortSignal(time());
  if(error)throw error;
  return (data??[]).flatMap(row=>{
   try{
    const p=JSON.parse(row.last_message);
    if(!days.includes(p.from)||p.from!==p.to||row.sync_key!==advertisingWindowKey(p.from,p.to))return [];
    const d=p.ledger_check;
    const verified=dailyAdvertisingBillingEvidence(p,p.from);
    const b=p.history_batch;
    const batch=b&&["v4","v3"].includes(b.version)&&size(b.confirmed)!==null&&size(b.requested)!==null?
     {version:String(b.version),confirmed:size(b.confirmed),requested:size(b.requested),
      status:b.reason==="empty"?"Пустой ответ":b.reason==="invalid"?"Ошибка формата":b.reason==="partial"?"Частично":"Получено"}:null;
    // Only numeric IDs from this day's catalog, in the admin diagnostic only.
    const ids:number[]=Array.isArray(p.ids)?p.ids.filter((id:unknown)=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0):[];
    const unresolved=new Set([...(Array.isArray(p.deferred)?p.deferred:[]),...ids.slice(size(p.next)??0)]);
    const skip=new Set(Array.isArray(p.excluded)?p.excluded:[]);
    const outstanding=ids.filter(id=>unresolved.has(id)&&!skip.has(id));
    const probes=outstanding.flatMap(id=>{
     const probe=p.period_probes?.[id];
     if(!probe||!Object.hasOwn(probeLabels,probe.reason)||
        ![probe.from,probe.to].every(v=>typeof v==="string"&&/^\d{4}-\d\d-\d\d$/.test(v)))return [];
     return [{id,version:probe.version==="v4"?"v4":"v3",reason:probeLabels[probe.reason],http:size(probe.http),solo:probe.solo===true,
      days:size(probe.days),from:String(probe.from),to:String(probe.to)}];
    });
    const sparse=ids.filter(id=>skip.has(id)&&p.sparse_reports?.[id]?.day===p.from);
    return [{day:String(p.from),batch,outstanding,probes,sparse,excluded:skip.size-sparse.length,complete:row.stage==="complete",
     conflict:p.missing_reason==="SKU_RECONCILIATION",confirmed:size(p.scope?.confirmed),total:size(p.ids?.length),
     pending:size(p.priority_scope?.priority_pending),background:size(p.priority_scope?.background_pending),
     ledger:ledgerDescription(d,!!verified),http:size(d?.http),rejected:size(d?.rejected),
     fresh:!!verified,accepted:size(d?.accepted),received:size(d?.received)}];
   }catch{return [];}
  }).sort((a,b)=>b.day.localeCompare(a.day));
 };
 const oz=async()=>{
  const {data,error}=await db.from("app_audit_events").select("details").eq("action","ozon_ad_discovery")
   .eq("details->>report_from",day).eq("details->>report_to",day)
   .order("created_at",{ascending:false}).limit(1).abortSignal(time());
  if(error)throw error;
  const r=data?.[0]?.details;
  if(!r)return null;
  return {source:r.source==="money"?"расходы или продажи":r.source==="expense"?"расходы":r.source==="product"?"товарные кампании":"каталог",
   scanned:size(r.scanned),selected:size(r.selected),expense:size(r.expense),product:size(r.product)};
 };
 const [yandex,wildberries,ozon]=await Promise.all([ym().catch(()=>null),wb().catch(()=>null),oz().catch(()=>null)]);
 return {day,yandex,wildberries,ozon};
}
