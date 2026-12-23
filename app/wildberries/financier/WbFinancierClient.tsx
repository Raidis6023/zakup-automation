"use client";
import {periodProfit} from "../../../lib/finance-register";
import { finance } from "@/lib/workspace/policy";
import {useWork} from "@/app/WorkAccess";
import { displayNumber } from "@/lib/number-display";
import {useFinanceState,useInitialReport} from '../../components/finance/finance-view';
import { DateField } from "@/app/ui/WorkspaceDateFields";
import PeriodPicker from "@/app/ui/PeriodPicker";
import { FINANCE_TARIFF_EFFECTIVE_FROM } from "@/lib/finance-tariff-date";
import FinanceDynamics from "../../components/finance/FinanceDynamics";
import FinancePanel from '../../components/finance/FinancePanel';
import { AbcRank, AbcToggle, useAbcColumn } from "../../components/finance/FinanceAbc";
import { wbDailyPoints } from "../../components/finance/finance-series";
import CostPerUnitComparison from '../../components/finance/CostPerUnitComparison';
import WbAdvertisingCharts from "../../components/finance/WbAdvertisingCharts";
import CopyArticle from "../../components/finance/CopyArticle";
import OrderFulfillmentPanels from "../../components/finance/OrderFulfillmentPanels";
import AccrualBreakdownList from '../../components/finance/AccrualBreakdownList';
import {downloadFinanceWorkbook} from "../../components/finance/export-xlsx";
import { Fragment, useEffect, useMemo, useState } from "react";
type Row={nm_id:string;article:string;name:string;master_code:string|null;manager:string;realization:number;gross_retail:number;to_transfer:number;delivery:number;storage_in_report:number|null;acceptance:number;penalty:number;deduction:number;rows:number;sales_units:number;return_units:number;buyouts:number;cogs:number|null;mayak_expense:number|null;preliminary_result:number|null;allocated_ad:number|null;allocated_storage:number|null;missing_rates:string[];cost_rub:number|null;mayak_rub:number|null;order_count:number;cancel_count:number;external_storage:number|null;operations:Record<string,{amount:number;count:number;realization:number;delivery:number;storage:number;penalty:number;deduction:number}>};
type Ad={nm_id:number;date:string;campaign_id:number;spend:number;views:number;clicks:number;orders:number;sum_price:number;atbs:number};
type Data={ad_allocation?:"confirmed"|"provisional"|"pending";allocation_version_saved?:boolean;finance_identity_audit?:{rows:number;duplicates:number;unidentified:number};finance_missing_days?:string[];finance_covered_days?:number;daily:Array<{day:string;finance_complete?:boolean;ad_complete?:boolean;booked_advertising?:number|null;orders_total?:number|null;orders_by_nm?:Record<string,number>;rows:Array<{nm_id:string;revenue:number;profit:number|null;orders:number;buyouts:number;cogs?:number|null;mayak?:number|null}>}>;ok:boolean;from:string;to:string;financial_rows:number;rows:Row[];cache?:{status:string;rowsSaved:number};ads:{items:Ad[];campaigns:number;coverage:string;warning:string|null};orders?:{rows:number;coverage:string};storage?:{rows:number;coverage:string};coverage:Record<string,string>;notice:string;promotion_actual:number;advertising_booked?:number|null;other_deductions:number;unallocated_financial:number;pending_allocation?:{advertising:number;storage:number};attributed?:{advertising:number;storage:number;storage_method:string};ad_sync?:{stage:string;last_error:string|null;processed:number;total:number;updated_at:string|null};unallocated?:Array<{name:string;amount:number;daily:Array<{date:string;amount:number;count:number}>}>};
export type WbFinanceReport = Data;
const qty=(v:number)=>new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0}).format(v);
function AdvertisingReconciliation({data}:{data:Data}){
 const stats=new Map<string,{sum:number;ids:Set<number>}>();
 for(const x of data.ads.items){
  const current=stats.get(x.date)??{sum:0,ids:new Set<number>()};
  current.sum+=x.spend;current.ids.add(x.campaign_id);stats.set(x.date,current);
 }
 const rub=(value:number|null|undefined)=>typeof value==="number"?money(value)+" ₽":"—";
 const complete=data.daily.filter(d=>d.ad_complete).length;
 return <details className="ozf-panel wb-ad-review">
  <summary style={{cursor:"pointer",fontWeight:650}}>Сверка рекламы WB · со статистикой {stats.size} из {data.daily.length} дн. · полная детализация {complete} из {data.daily.length} дн.</summary>
  <p className="ozf-notice">Удержания взяты из финансового отчёта и уже учтены в прибыли. Статистика кампаний показана справочно по дате активности. Суммы не складываются. Прочерк означает, что данные ещё не получены.</p>
  <div className="ozf-financial-scroll" style={{maxHeight:340}}><table className="ozf-table" aria-label="Реклама WB по дням">
   <thead><tr>{["Дата","Удержания WB","Расход по полученным строкам","Кампаний с данными","Детализация"].map(title=><th key={title}>{title}</th>)}</tr></thead>
   <tbody>{data.daily.slice().reverse().map(d=>{
    const day=stats.get(d.day);
    return <tr key={d.day}><td>{d.day.split("-").reverse().join(".")}</td><td>{rub(d.booked_advertising)}</td>
     <td>{rub(day?.sum)}</td><td>{day?.ids.size??"—"}</td><td>{d.ad_complete?"Полная":day?"Частичная":"Ожидается"}</td></tr>;
   })}</tbody>
  </table></div>
 </details>;
}
function WbBreakdown({row}:{row:Row}){
 const items=[
 {name:'Продажи и возвраты по цене покупателя',category:'Доход',count:row.sales_units+row.return_units,amount:row.realization},
 {name:'Комиссии и корректировки WB',category:'Начисления WB',count:row.rows,amount:row.to_transfer-row.realization},
 {name:'Логистика WB',category:'Расход',count:row.rows,amount:-row.delivery},
 {name:'Платная приёмка',category:'Расход',count:row.rows,amount:-row.acceptance},
 {name:'Штрафы',category:'Расход',count:row.rows,amount:-row.penalty},
 {name:'Прочие удержания по артикулу',category:'Расход',count:row.rows,amount:-row.deduction},
 {name:'Хранение по nmId (из начислений)',category:'Расход',count:0,amount:row.allocated_storage===null?null:-row.allocated_storage},
 {name:'Продвижение по nmId (из начислений)',category:'Расход',count:0,amount:row.allocated_ad===null?null:-row.allocated_ad},
 {name:'Себестоимость товаров',category:'Внешний расход',count:row.buyouts,amount:row.cogs===null?null:-row.cogs},
 {name:'ТК Маяк',category:'Внешний расход',count:row.sales_units,amount:row.mayak_expense===null?null:-row.mayak_expense}
 ];
 return <div className="ozf-income-unit-grid"><div><table className="ozf-breakdown-table"><thead><tr><th>Статья доходов / расходов</th><th>Категория</th><th>Операций</th><th>Общая сумма за период, ₽</th></tr></thead><tbody>
 {items.filter(x=>x.amount===null||Math.abs(x.amount)>.005).map((x,i)=><tr key={x.name+i}><td>{x.name}</td><td>{x.category}</td><td>{x.count||'—'}</td><td className={x.amount===null?'':x.amount<0?'ozf-bad':'ozf-good'}>{x.amount===null?'Нет данных':money(x.amount)}</td></tr>)}
 <tr className="ozf-breakdown-total"><td>Прибыль от продаж</td><td>Итог, предварительно</td><td>—</td><td className={row.preliminary_result!==null&&row.preliminary_result<0?'ozf-bad':'ozf-good'}>{row.preliminary_result===null?'Нужны ставки':money(row.preliminary_result)}</td></tr>
 </tbody></table></div><CostPerUnitComparison market="Wildberries" units={row.buyouts} items={[
  {name:'Комиссии и корректировки WB',amount:Math.max(0,row.realization-row.to_transfer)},
  {name:'Логистика',amount:row.delivery},{name:'Приёмка',amount:row.acceptance},
  {name:'Штрафы',amount:row.penalty},{name:'Другие удержания',amount:row.deduction},
  {name:'Хранение',amount:row.allocated_storage},{name:'Реклама',amount:row.allocated_ad},
  {name:'Себестоимость',amount:row.cogs},{name:'ТК Маяк',amount:row.mayak_expense}
 ]}/></div>;
}
const money=(v:number|null)=>displayNumber(v,"amount");
const day=(offset:number)=>{const d=new Date(Date.now()+7*3600000);d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);};
export default function WbFinancierClient(){
 const mayWrite=finance(useWork(),"wildberries",true);

const [reportCache]=useState(()=>new Map<string,{at:number;data:Data}>());
const [data,setData]=useFinanceState<Data|null>("report",null);
const [period, setPeriod] = useState(() => ({ from: data?.from ?? day(-7), to: data?.to ?? day(-1) }));
const { from, to } = period;
const [retryAt,setRetryAt]=useState(""),[now,setNow]=useState(Date.now());
useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(id);},[]);
const blocked=Boolean(retryAt&&Date.parse(retryAt)>now);
const [error,setError]=useState(""),[busy,setBusy]=useState(false),[syncing,setSyncing]=useState(false),[progress,setProgress]=useState(""),[filter,setFilter]=useFinanceState("search",""),[selected,setSelected]=useState("");
const [sort,setSort]=useFinanceState<{key:string;dir:1|-1}>("sort",{key:"profit",dir:-1});
const [showAbc, toggleAbc] = useAbcColumn(sort.key, () => setSort({ key: "profit", dir: -1 }));
const [validFrom,setValidFrom]=useState<string>(FINANCE_TARIFF_EFFECTIVE_FROM),[costInput,setCostInput]=useState(""),[mayakInput,setMayakInput]=useState(""),[savingRates,setSavingRates]=useState(false);
const [managerInput,setManagerInput]=useState(''),[managerSaving,setManagerSaving]=useState(false),[historyBusy,setHistoryBusy]=useState(false),[adsSyncing,setAdsSyncing]=useState(false);
// Re-read the cache only. Never trigger a marketplace import on this timer.
useEffect(()=>{
 if(!data||data.ads.coverage==='cached_complete'||busy||syncing||adsSyncing||blocked||data.from!==from||data.to!==to)return;
 const controller=new AbortController();
 let reading=false;
 const id=setInterval(async()=>{
  if(document.hidden||reading)return;
  reading=true;
  try{
   const q=new URLSearchParams({from,to});
   const response=await fetch('/api/agents/wb-finance?'+q,{cache:'no-store',signal:controller.signal});
   if(!response.ok)return;
   const updated:Data=await response.json();
   if(controller.signal.aborted||!updated.ok||updated.from!==from||updated.to!==to)return;
   reportCache.set(q.toString(),{at:Date.now(),data:updated});
   setData(updated);
  }catch{/* A transient refresh failure must not erase a visible report. */}
  finally{reading=false}
 },90000);
 return ()=>{clearInterval(id);controller.abort()};
},[data,busy,syncing,adsSyncing,blocked,from,to,reportCache,setData]);
async function load(refresh=false){if(blocked)return;setBusy(true);setError("");try{
const q=new URLSearchParams({from,to});const cached=reportCache.get(q.toString());if(!refresh&&cached&&Date.now()-cached.at<(cached.data.ads.coverage==='cached_complete'?30*60000:60000)){setData(cached.data);setSelected('');return;}const r=await fetch("/api/agents/wb-finance?"+q,{cache:"no-store"});
const obj=await r.json();if(r.status===429&&obj.retryAt)setRetryAt(obj.retryAt);if(!r.ok||!obj.ok)throw new Error(obj.error??"Ошибка загрузки");setRetryAt("");reportCache.set(q.toString(),{at:Date.now(),data:obj});setData(obj);setSelected("");
}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
useInitialReport(!!data,load);
async function syncAll(){setSyncing(true);setError("");setProgress("WB собирает финансы, заказы, рекламу и хранение. Это может занять несколько минут…");try{const response=await fetch("/api/agents/wb-finance-cron",{method:"POST",cache:"no-store"});const body=await response.json();if(!response.ok||!body.ok)throw Error(body.error??body.finance?.error??"Не удалось запустить полную выгрузку WB");const aux=body.auxiliary??{};setProgress("Выгрузка завершена: финансы — "+String(body.finance?.status??"проверены")+", заказы — "+String(aux.orders?.rows??0)+", реклама — "+String(aux.advertising?.rows??0)+", хранение — "+String(aux.storage?.rows??aux.storage?.status??0)+".");reportCache.clear();await load(true);}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setSyncing(false);}}
async function syncAdvertising(){
 setAdsSyncing(true);setError('');setProgress('Загружаем рекламу WB отдельно от заказов и финансов; сохраняем прогресс по кампаниям…');
 try{
  const response=await fetch('/api/agents/wb-finance-aux-sync?scope=ads',{method:'POST',cache:'no-store'});
  const body=await response.json();
  const x=body.advertising??{};
  if(!response.ok||!body.ok)throw Error(x.error??body.error??'Не удалось загрузить рекламу WB');
  setProgress(x.status==='complete'?'Рекламные кампании WB загружены. Обновляем отчёт.':
   x.status==='partial'?'Выгрузка продолжается. Обработано '+String(x.processed??0)+' из '+String(x.total??0)+' кампаний.':
   'Выгрузка ещё не завершена. Ожидаем статистику WB.');
  reportCache.clear();await load(true);
 }catch(e){setError(e instanceof Error?e.message:'Ошибка рекламной выгрузки');}finally{setAdsSyncing(false);}
}
const adsByNm=new Map<string,{spend:number;views:number;clicks:number;orders:number;sum_price:number}>();
for(const a of data?.ads.items??[]){const k=String(a.nm_id),v=adsByNm.get(k)??{spend:0,views:0,clicks:0,orders:0,sum_price:0};v.spend+=a.spend;v.views+=a.views;v.clicks+=a.clicks;v.orders+=a.orders;v.sum_price+=a.sum_price;adsByNm.set(k,v);}
const rows=(data?.rows??[]).filter(r=>r.nm_id!=='unallocated').filter(r=>[r.master_code,r.manager,r.article,r.nm_id,r.name].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
const defs=[['master_code','ЕНОТ'],['manager','КМ'],['article','Артикул'],['nm_id','Артикул WB'],['profit','Прибыль от продаж, ₽'],['revenue','Выручка, ₽'],['advertising','Реклама, ₽'],['adStats','Кампании, ₽ (справочно)'],['drr','ДРР'],['storage','Хранение, ₽'],['orders','Заказы'],['cancels','Отмены'],['buyouts','Выкупы'],['roas','ROAS'],['inTransit','Товары в пути'],['transitRevenue','Выручка с товарами в пути'],['transitDrr','ДРР с товарами в пути'],['wbStock','Остатки WB'],['crossdock','В пути на склады'],['mainStock','Аведэкс основной'],['oxStock','Аведэкс ОХ'],['totalStock','Итого остатки'],['delivery','Логистика, ₽'],['acceptance','Приёмка, ₽'],['penalty','Штрафы, ₽'],['cogs','Себестоимость, ₽'],['mayak','ТК Маяк, ₽'],['perUnit','Прибыль/ед., ₽'],['china','В пути из Китая'],['abc','ABC'],['discontinued','Выведено из продажи']] as const;
const columns = defs.filter(([key]) => showAbc || key !== "abc");
type Key=typeof columns[number][0];
const abcRanks=(()=>{
 const sorted=[...rows].filter(r=>r.gross_retail>0).sort((a,b)=>b.gross_retail-a.gross_retail);
 const total=sorted.reduce((n,r)=>n+r.gross_retail,0),out=new Map<string,string>();let running=0;
 for(const r of sorted){out.set(r.nm_id,total>0&&running/total<.8?'A':total>0&&running/total<.95?'B':'C');running+=r.gross_retail;}
 return out;
})();
const value=(r:Row,k:Key):number|string|null=>{
 switch(k){case 'master_code':case 'manager':case 'article':case 'nm_id':return r[k]??'';
 case 'profit':return r.preliminary_result;case 'revenue':return r.gross_retail;case 'advertising':return r.allocated_ad;
 case 'adStats':return adsByNm.get(r.nm_id)?.spend??null;
 case 'drr':return r.allocated_ad===null||r.gross_retail<=0?null:r.allocated_ad/r.gross_retail*100;
 case 'storage':return r.allocated_storage;case 'orders':return r.order_count;case 'cancels':return r.cancel_count;
 case 'buyouts':return r.buyouts;case 'delivery':return r.delivery;case 'acceptance':return r.acceptance;
 case 'penalty':return r.penalty;case 'cogs':return r.cogs;case 'mayak':return r.mayak_expense;
 case 'perUnit':return r.preliminary_result===null||r.buyouts<=0?null:r.preliminary_result/r.buyouts;
 case 'roas':return r.preliminary_result!==null&&r.allocated_ad!==null&&r.allocated_ad>0?r.preliminary_result/r.allocated_ad:null;
 case 'abc':return abcRanks.get(r.nm_id)??null;
 default:return null;}
};
const sortedRows=[...rows].sort((a,b)=>{const x=value(a,sort.key as Key),y=value(b,sort.key as Key);
 if(x===null&&y!==null)return 1;if(y===null&&x!==null)return -1;
 return (typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??''),'ru',{numeric:true}))*sort.dir;});
const wholeSeries=useMemo(()=>wbDailyPoints(data?.daily??[],data?.ads.items??[]),[data]);

const display=(r:Row,k:Key)=>{
 const v=value(r,k);
 if(k==='master_code'||k==='manager'||k==='nm_id')return String(v||'—');
 if(k==='abc')return <AbcRank value={v} />;
 if(k==='discontinued')return v===null?'—':String(v);
 if(['orders','cancels','buyouts','inTransit','wbStock','crossdock','mainStock','oxStock','totalStock','china'].includes(k))return v===null?'—':qty(Number(v));
 if(k==='drr'||k==='transitDrr')return displayNumber(typeof v==='number'?v:null,"percent","%");
  if(k==='roas')return displayNumber(typeof v==='number'?v:null,"coefficient","×");
  if(k==='perUnit')return displayNumber(typeof v==='number'?v:null,"unitExpense");
 if(k==='article')return r.article||r.nm_id;
 if(v===null)return k==='profit'||k==='cogs'||k==='mayak'?'Нужны ставки':'Нет данных';
 if(typeof v!=='number')return String(v);
 return money(['advertising','adStats','storage','delivery','acceptance','penalty','cogs','mayak'].includes(k)?-v:v);
};
const totalFor=(k:Key):number|null=>{
 if(k==='profit')return allRatesFilled?profitTotal:null;
 if(k==='advertising')return filter.trim()?rows.every(r=>r.allocated_ad!=null)?sum(r=>r.allocated_ad!):null:data?.advertising_booked??null;
 if(k==='adStats'){
  const selected=filter.trim()?new Set(rows.map(r=>r.nm_id)):null;
  const items=data?.ads.items.filter(a=>!selected||selected.has(String(a.nm_id)));
  return items?.length?items.reduce((sum,a)=>sum+a.spend,0):null;
 }
 if(k==='storage')return data?.storage?.coverage==='cached_complete'?data.attributed?.storage??0:null;
 if(k==='drr'){const revenue=sum(r=>r.gross_retail),ad=totalFor('advertising');return ad!=null&&revenue>0?100*ad/revenue:null;}
 if(['roas','inTransit','transitRevenue','transitDrr','wbStock','crossdock','mainStock','oxStock','totalStock','china','abc','discontinued'].includes(k))return null;
 if(k==='perUnit'){const u=sum(r=>r.buyouts);return allRatesFilled&&u>0?profitTotal/u:null;}
 if(['master_code','manager','article','nm_id'].includes(k))return null;
 if(k==='cogs'||k==='mayak')return allRatesFilled?sum(r=>Number(value(r,k)??0)):null;
 return sum(r=>Number(value(r,k)??0));
};
const itemSeries=useMemo(()=>selected?wbDailyPoints(data?.daily??[],data?.ads.items??[],selected):[],[data,selected]);
const active=rows.find(r=>r.nm_id===selected);
function selectRow(r:Row){if(selected===r.nm_id){setSelected('');return;}setSelected(r.nm_id);setCostInput(r.cost_rub==null?'':String(r.cost_rub));setMayakInput(r.mayak_rub==null?'':String(r.mayak_rub));setManagerInput(r.manager==='Не назначен'?'':r.manager);}
async function saveRates(){if(!active)return;setSavingRates(true);setError('');try{
 const response=await fetch('/api/agents/wb-finance-rates',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nm_id:active.nm_id,valid_from:validFrom,cost:costInput,mayak:mayakInput})});
 const body=await response.json();if(!response.ok)throw Error(body.error??'Ошибка сохранения');
 const id=active.nm_id;reportCache.clear();await load(true);setSelected(id);
 }catch(e){setError(e instanceof Error?e.message:'Ошибка сохранения');}finally{setSavingRates(false);}}

async function saveManager(){
 if(!active?.master_code)return;setManagerSaving(true);setError('');
 try{
  const res=await fetch('/api/agents/wb-finance-manager',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nm_id:active.nm_id,master_code:active.master_code,manager_name:managerInput})});
  const body=await res.json();if(!res.ok)throw Error(body.error??'Ошибка назначения КМ');
  const article=active.nm_id;reportCache.clear();await load(true);setSelected(article);
 }catch(e){setError(e instanceof Error?e.message:'Ошибка сохранения КМ');}finally{setManagerSaving(false);}
}
async function restoreOctober(){
 setHistoryBusy(true);setProgress('Проверяем выгрузку WB за 1–2 октября и лимит запросов…');
 try{
  const res=await fetch('/api/agents/wb-finance-history-cron',{method:'POST'}),body=await res.json();
  if(!res.ok)throw Error(body.error??'Ошибка восстановления WB');
  setProgress('История 1–2 октября: '+String(body.status??'обработка')+(body.retryAt?' · следующая попытка '+body.retryAt:''));
  reportCache.clear();if(body.status==='complete')await load(true);
 }catch(e){setError(e instanceof Error?e.message:'Ошибка восстановления WB');}finally{setHistoryBusy(false);}
}
const sum=(fn:(r:Row)=>number)=>rows.reduce((t,r)=>t+fn(r),0);
const profitTotal=periodProfit(rows.map(r=>r.preliminary_result),data?.unallocated_financial??0,data?.finance_missing_days?.length??0);
const allRatesFilled=profitTotal!==null;
const totalAdRevenueByDay=Object.fromEntries((data?.daily??[]).filter(d=>d.finance_complete).map(d=>[d.day,d.rows.reduce((total,r)=>total+r.revenue,0)]));
const missingRateArticles=rows.filter(r=>r.missing_rates.length>0).length;
const adCovered=data?.ads.coverage==="cached_complete";
const exportRows=data?.rows??[];
const missingRows=exportRows.filter(r=>r.missing_rates.length>0||!r.master_code||r.manager==="Не назначен");
function exportFinancialResult(){
 if(!data)return;
 const {from,to}=data;
 return downloadFinanceWorkbook(`WB_финрез_${from}_${to}.xlsx`,[
  {name:"Финансовый результат",rows:exportRows.map(r=>{const ad=adsByNm.get(r.nm_id)?.spend??null;return {
   "Код товара":r.master_code,"КМ":r.manager,"Артикул":r.article,"nmId":r.nm_id,"Товар":r.name,
   "Прибыль от продаж, ₽":r.preliminary_result,"Выручка, ₽":r.gross_retail,"Реклама, ₽":r.allocated_ad,"Распределение рекламы":data?.ad_allocation==="provisional"?"Предварительное":adCovered?"После сверки":"Ожидает данных","Хранение, ₽":r.allocated_storage,
   "Логистика, ₽":r.delivery,
   "Приёмка, ₽":r.acceptance,"Штрафы, ₽":r.penalty,"Продвижение/удержания, ₽":r.deduction,"Реклама по артикулам (справочно), ₽":ad,
   "Заказы, шт":r.order_count,"Отмены, шт":r.cancel_count,"Выкупы, шт":r.buyouts,
   "Себестоимость, ₽":r.cogs,"Себестоимость, ₽/шт":r.cost_rub,"ТК Маяк, ₽":r.mayak_expense,
   "ТК Маяк, ₽/шт":r.mayak_rub,"Чего не хватает":r.missing_rates.join("; ")};
  })},
  {name:"Итоги",rows:[{"Период с":from,"Период по":to,"Предварительный результат, ₽":periodProfit(exportRows.filter(r=>r.nm_id!=="unallocated").map(r=>r.preliminary_result),data.unallocated_financial,data.finance_missing_days?.length??0),
   "В том числе нераспределённые операции, ₽":data.unallocated_financial,
   "Выручка, ₽":exportRows.filter(r=>r.nm_id!=="unallocated").reduce((sum,r)=>sum+r.gross_retail,0),"Удержания WB за рекламу, ₽":data?.advertising_booked??null,"Статистика кампаний":adCovered?"Полная":data?.ads.items.length?"Частичная":"Ожидается","Реклама распределена, ₽":adCovered?data?.attributed?.advertising??null:null,"Реклама ожидает распределения, ₽":data?.pending_allocation?.advertising??null,"Хранение распределено, ₽":data?.attributed?.storage??null,"Артикулов":exportRows.length}]}
 ]);
}
function exportMissingData(){
 if(!data)return;
 const {from,to}=data;
 return downloadFinanceWorkbook(`WB_недостающие_данные_${from}_${to}.xlsx`,[
  {name:"Недостающие данные",rows:missingRows.map(r=>({"Код товара":r.master_code,"Артикул":r.article,"nmId":r.nm_id,
   "Товар":r.name,"КМ":r.manager==="Не назначен"?"":r.manager,"Себестоимость, ₽/шт":r.cost_rub,
   "ТК Маяк, ₽/шт":r.mayak_rub,"Чего не хватает":r.missing_rates.join("; "),"Период с":from,"Период по":to}))}
 ]);
}
return <div className="ozf-layout">
<section className="ozf-panel">
<div className="ozf-filters">
<label>Период<PeriodPicker label="Финансы Wildberries" period={period} yesterday={day(-1)}
  maxDate={day(0)} disabled={busy} onChange={setPeriod} /></label>
<label>КМ <select disabled><option>Все КМ · справочник ожидается</option></select></label>
<button className="ozf-btn ozf-primary" disabled={busy||blocked} onClick={()=>void load()}>{busy?"Загружаем...":blocked?"Лимит WB · ожидание":"Сформировать"}</button>
<button className="ozf-btn" disabled={busy||blocked} onClick={()=>void load(true)}>Обновить отчёт</button>
<button className="ozf-btn" disabled={!mayWrite || busy||syncing} onClick={()=>void syncAll()}>{syncing?"Выгружаем все данные…":"Загрузить все данные WB"}</button>
<button className="ozf-btn" disabled={!mayWrite || adsSyncing} onClick={()=>void syncAdvertising()}>{adsSyncing?'Загружаем рекламу…':'Загрузить рекламу WB'}</button>
<button className="ozf-btn" disabled={!mayWrite || historyBusy} onClick={()=>void restoreOctober()}>{historyBusy?'Восстанавливаем…':'Восстановить 1–2 октября'}</button>
{!data&&<div className="ozf-report-actions"><button className="ozf-btn" disabled={!data} onClick={()=>void exportFinancialResult()}>Скачать</button>
<button className="ozf-btn" disabled={!data} onClick={()=>void exportMissingData()}>Недостающие данные XLSX · {missingRows.length}</button>
<a className="ozf-btn" aria-disabled="true">Скачать исходные данные XLSX</a></div>}
</div>
{error&&<p className="ozf-error" role="alert">{error}</p>}
{progress&&<p className="ozf-progress" role="status">{progress}</p>}
{blocked&&<p className="ozf-notice">Запросы временно заблокированы. Следующая попытка после {new Date(retryAt).toLocaleTimeString("ru-RU",{timeZone:"Asia/Krasnoyarsk"})} (Красноярск). Осталось {Math.ceil((Date.parse(retryAt)-now)/1000)} сек.</p>}
</section>
{busy&&!data&&<div className="bi-skeleton" role="status">Подготавливаем полный отчёт…</div>}
{data&&<>
<p className="ozf-report-period">Показан период: <b>{data.from} — {data.to}</b> включительно.</p>
<OrderFulfillmentPanels market="wb" from={data.from} to={data.to} report={data}/>
<FinancePanel kind="summary" id="wb-finance-main" actions={<>
<button className="ozf-btn" disabled={!data} onClick={()=>void exportFinancialResult()}>Скачать</button>
<button className="ozf-btn" disabled={!data} onClick={()=>void exportMissingData()}>Недостающие данные XLSX · {missingRows.length}</button>
<a className="ozf-btn" aria-disabled={!data} href={data?`/api/agents/wb-finance-export?from=${data.from}&to=${data.to}`:undefined}>Скачать исходные данные XLSX</a>{Boolean(data.unallocated?.length)&&<a className="ozf-btn ozf-jump" href="#wb-unallocated">Нераспределённые расходы ↓</a>}
</>}>
<div className="ozf-kpi-grid">
{[{label:'Прибыль от продаж',value:allRatesFilled?profitTotal:null,unit:'₽'},{label:'Выручка',value:sum(r=>r.gross_retail),unit:'₽'},{label:'Реклама · удержания WB',value:totalFor('advertising'),unit:'₽'},{label:'Хранение',value:data.attributed?.storage??null,unit:'₽'},{label:'Заказы',value:sum(r=>r.order_count),unit:'шт.'},{label:'Выкупы',value:sum(r=>r.buyouts),unit:'шт.'}].map(item=><div className={"ozf-kpi "+(item.value===null?"":item.label==="Прибыль от продаж"?(item.value<0?"ozf-bad":item.value>0?"ozf-good":""):item.label==="Выручка"&&item.value>0?"ozf-good":(item.label==="Реклама · удержания WB"||item.label==="Хранение")&&item.value!==0?"ozf-bad":"")} key={item.label}><span>{item.label}</span><strong>{item.value===null?'Нет данных':(item.unit==='шт.'?qty(item.value):money(item.value))+' '+item.unit}</strong></div>)}
</div>
{(data.cache?.status!=="complete"||Boolean(data.finance_missing_days?.length))&&<p className="ozf-error" role="alert">НЕПОЛНАЯ ФИНАНСОВАЯ ИСТОРИЯ: отчёт WB ещё не отдал операции за {data.finance_missing_days?.slice(0,7).join(', ')||'указанные дни'}. Сохранено {data.cache?.rowsSaved?.toLocaleString("ru-RU")??"?"} строк. Финансовые итоги предварительные и не пригодны для решений.</p>}
{data.finance_identity_audit&&<p className={data.finance_identity_audit.duplicates||data.finance_identity_audit.unidentified?"ozf-error":"ozf-notice"}>Проверка идентификаторов финансовых операций: {data.finance_identity_audit.rows.toLocaleString("ru-RU")} строк, повторов {data.finance_identity_audit.duplicates.toLocaleString("ru-RU")}, без проверяемого ID {data.finance_identity_audit.unidentified.toLocaleString("ru-RU")}. {data.finance_identity_audit.duplicates||data.finance_identity_audit.unidentified?"Исторические данные требуют сверки; суммы автоматически не изменены.":"Проверка не заменяет сверку с отчётом из кабинета WB."}</p>}
<p className="ozf-notice" style={{marginTop:16}}>Покрытие: финансы — <b>{data.coverage.finance}</b>, заказы — <b>{data.coverage.orders}</b>, реклама — <b>{data.coverage.advertising}</b>, хранение — <b>{data.coverage.paid_storage}</b>. Неполные разделы не подменяются нулями. {data.ads.warning}</p>
<p className="ozf-notice">Удержания за продвижение учтены один раз. Суммы кампаний определяют доли товаров.</p>
{data.ad_allocation==="provisional"&&<p role="status" className="ozf-notice"><b>Предварительное распределение рекламы.</b> Использованы известные расходы кампаний. После сверки доли пересчитаются автоматически. Прочерк означает, что доля ещё неизвестна.</p>}
{data.allocation_version_saved===false&&<p role="alert">Версию распределения не удалось сохранить. Предыдущие версии остаются в журнале.</p>}
 {(Boolean(data.pending_allocation?.advertising)||Boolean(data.pending_allocation?.storage))&&<p className="ozf-error">Уже включены в общий финансовый результат, но ожидают распределения по артикулам: реклама {money(data.pending_allocation?.advertising??0)} ₽, хранение {money(data.pending_allocation?.storage??0)} ₽.</p>}
<p className="ozf-notice">Без расчёта прибыли — <b>{rows.filter(r=>r.preliminary_result===null).length}</b>. Со ставками или привязками для проверки — {missingRateArticles}. {allRatesFilled?<>Предварительный итог за выбранный период (с нераспределёнными расходами): <b>{money(profitTotal)} ₽</b>. Рекламные расходы учитываются в итоговой сумме один раз.</>:<>После заполнения ставок по всем артикулам здесь появится предварительный итог.</>}</p>
<AdvertisingReconciliation data={data}/>
 </FinancePanel>
 <FinanceDynamics overview marketplace="wb" from={data.from} to={data.to} provided={wholeSeries} selected="revenue" expectedProfit={allRatesFilled?profitTotal:null}>
 <WbAdvertisingCharts rows={data.ads.items} from={data.from} to={data.to} complete={data.ads.coverage==='cached_complete'} revenues={totalAdRevenueByDay}/>
 <p className="ozf-notice">Статус рекламной выгрузки: <b>{adCovered?"завершена":data.ads.items.length||data.ad_sync?.stage==="partial"?"загружена часть данных":"ожидаются данные WB"}</b>{data.ad_sync?.last_error?' · '+data.ad_sync.last_error:''}. В итоге по рекламе показаны удержания WB. {!adCovered&&"Распределение по товарам ожидает полной статистики."} В колонке «Кампании» доступны уже полученные расходы.</p>
</FinanceDynamics>
<FinancePanel kind="products">
<div className="ozf-section-tools">
   <input className="workspace-search-field" placeholder="ЕНОТ, товар или КМ" aria-label="Поиск товара WB" value={filter} onChange={e=>setFilter(e.target.value)}/>
   <AbcToggle pressed={showAbc} onToggle={toggleAbc} />
 </div>
<div className="ozf-financial-scroll" role="region" aria-label="Финансовый результат WB">
<table className="ozf-table ozf-financial-table" style={{minWidth:1950}}>
<thead><tr>{columns.map(([k,label])=><th key={k}><button type="button" className="ozf-sort-control" onClick={()=>setSort(old=>({key:k,dir:old.key===k&&old.dir===-1?1:-1}))}>{label}{sort.key===k?(sort.dir===-1?' ↓':' ↑'):' ↕'}</button></th>)}</tr></thead>
<tbody>{sortedRows.map(r=><Fragment key={r.nm_id}><tr className={selected===r.nm_id?'ozf-row-active':''}>
{columns.map(([k])=><td key={k} className={k==='abc'?'finance-abc-cell':k==='profit'&&r.preliminary_result!==null?(r.preliminary_result<0?'ozf-bad':'ozf-good'):k==='advertising'?r.allocated_ad!==null&&r.gross_retail>0&&r.allocated_ad/r.gross_retail>.11?'ozf-bad':'':''}>
{k==='article'?<><button className="ozf-article-btn" aria-expanded={selected===r.nm_id} onClick={()=>selectRow(r)}>{selected===r.nm_id?'▾':'▸'} {r.article||r.nm_id}</button><CopyArticle article={r.article||r.nm_id}/></>:display(r,k)}
</td>)}</tr>
{selected===r.nm_id&&active&&<tr className="ozf-expanded-row"><td colSpan={columns.length} onClick={e=>e.stopPropagation()}><div className="ozf-expanded-content">
<div className="ozf-pinned-article"><strong>{active.article||active.nm_id} · WB {active.nm_id}</strong><CopyArticle article={active.article||active.nm_id}/></div>
<p>{active.name||"Товар WB"} · {active.rows} строк финансового отчёта · {data.from} — {data.to}</p><WbBreakdown row={active}/><details className="ymf-rate-edit"><summary>Изменить КМ, себестоимость и ТК «Маяк»</summary><div className="ozf-rate-editor"><h3>Тарифы и коммерческий менеджер</h3><div className="ozf-filters"><label>КМ <input disabled={!mayWrite} value={managerInput} onChange={e=>setManagerInput(e.target.value)} placeholder="Ответственный КМ"/></label><button className="ozf-btn" onClick={()=>void saveManager()} disabled={!mayWrite || managerSaving}>{managerSaving?'Сохраняем…':'Сохранить КМ'}</button></div>{!active.master_code&&<p className="ozf-error">Для назначения КМ требуется подтверждённый ЕНОТ.</p>}<div className="ozf-filters">
<label>Действуют с <DateField  value={validFrom} onChange={e=>setValidFrom(e.target.value)}/></label>
<label>Себестоимость, ₽/шт <input disabled={!mayWrite} inputMode="decimal" value={costInput} onChange={e=>setCostInput(e.target.value)} placeholder="Не задана"/></label>
<label>ТК «Маяк», ₽/шт <input disabled={!mayWrite} inputMode="decimal" value={mayakInput} onChange={e=>setMayakInput(e.target.value)} placeholder="Не задана"/></label>
<button className="ozf-btn ozf-primary" disabled={!mayWrite || savingRates||busy} onClick={()=>void saveRates()}>{savingRates?"Сохраняем…":"Сохранить и пересчитать"}</button></div>
<p>Расчёт по датам операций. Продажи {active.sales_units}, возвраты {active.return_units}, выкупы {active.buyouts}. Себестоимость: {money(active.cogs)} ₽; ТК «Маяк»: {money(active.mayak_expense)} ₽. Предварительный результат: {money(active.preliminary_result)} ₽.</p>
{active.missing_rates.length>0&&<p className="ozf-error">Не хватает: {active.missing_rates.join(', ')}</p>}
</div></details><FinanceDynamics marketplace="wb" from={data.from} to={data.to} provided={itemSeries} selected="revenue"/>
<WbAdvertisingCharts rows={data.ads.items} from={data.from} to={data.to} complete={data.ads.coverage==='cached_complete'} nmId={active.nm_id} revenues={totalAdRevenueByDay}/>


</div></td></tr>}</Fragment>)}</tbody>
<tfoot><tr><th colSpan={4}>Итого · {rows.length} артикулов</th>
{columns.slice(4).map(([k])=><th key={k}>
{k==='abc'?'—':totalFor(k)===null?'Нет данных':k==='drr'?displayNumber(totalFor(k),"percent","%"):k==="perUnit"?displayNumber(totalFor(k),"unitExpense"):k==='orders'||k==='cancels'||k==='buyouts'?qty(totalFor(k)!):money(['advertising','adStats','storage','delivery','acceptance','penalty','cogs','mayak'].includes(k)?-totalFor(k)!:totalFor(k)!)}
</th>)}</tr></tfoot>
</table></div>
</FinancePanel>
 {Boolean(data.unallocated?.length)&&<details id="wb-unallocated" className="ozf-panel ozf-collapsible-register"><summary><strong>Нераспределённые расходы</strong><span>Детализация по датам и ID</span></summary><div className="ozf-register-content"><AccrualBreakdownList market="wb" from={data.from} to={data.to} items={data.unallocated??[]} total={(data.unallocated??[]).reduce((s,x)=>s+x.amount,0)} totalLabel="Итого нераспределённые операции"/></div></details>}
</>}
</div>;
}
