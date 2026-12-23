'use client';
import { finance } from "@/lib/workspace/policy";
import {useWork} from "@/app/WorkAccess";
import { displayNumber } from "@/lib/number-display";
import {useFinanceState,useInitialReport} from '../../components/finance/finance-view';
import PeriodPicker from "@/app/ui/PeriodPicker";
import {useEffect,useRef,useState} from 'react';
import {rules} from '../../../lib/yandex/finance';
import type {readFinance} from '../../../lib/yandex/finance-cache';
import YandexFinanceTable,{type RateInput} from './YandexFinanceTable';
import AccrualBreakdownList from '../../components/finance/AccrualBreakdownList';
import {downloadFinanceWorkbook} from '../../components/finance/export-xlsx';
import {clearFinanceSeries} from '../../components/finance/finance-series-cache';
import OrderFulfillmentPanels from '../../components/finance/OrderFulfillmentPanels';
type Data=NonNullable<Awaited<ReturnType<typeof readFinance>>>&{partial_coverage?:boolean;requested_from?:string;requested_to?:string;coverage_warning?:string};
const money=(n:number)=>displayNumber(n/100,"amount","₽");
const localDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Krasnoyarsk',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const shift=(day:string,delta:number)=>new Date(Date.parse(day+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
const moneyExact=(n:number|null)=>n===null?'—':(n/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽';
function AdvertisingDetails({review}:{review:Data['adReview']}){
 const order=review.basis==='order';
 const diff=review.days.filter(d=>d.residual!==null&&Math.abs(d.residual)>1).length;
 return <details className="ozf-panel ymf-ad-check">
  <summary><strong>Сверка рекламы</strong> · {order?'по дате заказа':'по дате услуги'} · {moneyExact(order?review.order:review.service)}
   {diff>0&&<span>Проверить расхождения · {diff}</span>}</summary>
  <div className="ymf-ad-content">
   <div className="ymf-ad-cards">
    <div>Начислено за услуги<strong>{moneyExact(review.service)}</strong></div>
    <div>В расчёте по заказам<strong>{moneyExact(review.order)}</strong></div>
    <div>Исключения по дате заказа<strong>{moneyExact(review.service-review.order)}</strong></div>
   </div>
   <p>Режим по заказам учитывает буст продаж, когда обе даты входят в период. Расходы без номера заказа учитываются по дате услуги в обоих режимах.</p>
   {review.reasons.map(r=><p key={r.sheet+r.reason}>{r.sheet} · {r.reason} · операций {r.count} · {moneyExact(r.amount)}</p>)}
   <p>Сверка по дате услуги. Из суммы кампаний вычитаем начисление, скидки, баллы и бонусы. Баннеры той же кампании показываем справочно, если они точно объясняют остаток. Прочерк означает отсутствие данных. В расходы включена только финансовая сумма.</p>
   <div className="ozf-scroll"><table className="ozf-table"><thead><tr>
    {['Дата','Услуга','Кампании','До скидок','Баллы','Бонусы','Скидка за акции','Баннеры в кампании','По финансам','Разница'].map(v=><th key={v}>{v}</th>)}
   </tr></thead><tbody>{review.days.map(d=><tr key={d.day+d.sheet}>
    <td>{d.day.split('-').reverse().join('.')}</td><td>{d.sheet}</td>
    {[d.campaign,d.gross,d.points,d.bonuses,d.joint,d.banners,d.amount,d.residual].map((v,i)=><td key={i} className={i===7&&v!==null&&Math.abs(v)>1?'ymf-ad-diff':''}>{moneyExact(v)}</td>)}
   </tr>)}</tbody></table></div>
  </div>
 </details>;
}
export default function YandexFinancierClient(){
 const mayWrite=finance(useWork(),"yandex_market",true);

 const [data,setData]=useFinanceState<Data|null>("report",null);
 const defaultTo=shift(localDay(),-1),defaultFrom=shift(defaultTo,-6);
 const [period, setPeriod] = useState(() => ({
   from: data?.requested_from??data?.from??defaultFrom,
   to: data?.requested_to??data?.to??defaultTo,
 }));
 const { from, to } = period;
 const [adBasis,setAdBasis]=useState<'service'|'order'>(data?.adReview.basis??'service');
 const [adBusy,setAdBusy]=useState(false),[adStatus,setAdStatus]=useState('');
 const [rateRevision,setRateRevision]=useState(0);
  const [error,setError]=useState(""),[busy,setBusy]=useState(false),[progress,setProgress]=useState(''),[savingRate,setSavingRate]=useState(false),[statusSaving,setStatusSaving]=useState(false);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 async function request(url:string,body?:unknown){const r=await fetch(url,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error??'Ошибка запроса');return d;}
 async function load(){setError('');setBusy(true);try{const d=await request(`/api/agents/yandex-finance?schemes=1&from=${from}&to=${to}&adBasis=${adBasis}`);if(alive.current){setData(d);setProgress('');}}catch(e){if(alive.current)setError(e instanceof Error?e.message:'Ошибка');}finally{if(alive.current)setBusy(false);}}
 useInitialReport(!!data,load);
 async function sync(){setBusy(true);setError('');try{
  if(to>shift(localDay(),-1))throw new Error('Нельзя выгружать будущие даты. Последний полный календарный день: '+shift(localDay(),-1)+'.');
  let job=await request('/api/agents/yandex-finance-sync',{action:'start',from,to});
  const phases:Record<string,string>={services_request:'Запрос отчёта услуг',services_poll:'ЯМ формирует отчёт услуг',orders_request:'Ожидание лимита перед запросом заказов',orders_poll:'ЯМ формирует отчёт заказов',order_units_pull:'Загрузка количества заказанных единиц',done:'Готово'};
  while(alive.current&&job.status==='loading'){
   setProgress(`${phases[job.phase]??job.phase} · ${job.date_from} — ${job.date_to}`);
   job=await request('/api/agents/yandex-finance-sync',{action:'advance',id:job.id});
   if(job.status==='loading')await new Promise(resolve=>setTimeout(resolve,job.phase==='order_units_pull'?500:8000));
  }
  if(job.status==='failed')throw new Error(job.error??'Не удалось загрузить отчёты');
  if(alive.current){setProgress(job.error?'Отчёты загружены. '+job.error:'Отчёты загружены');setData(await request(`/api/agents/yandex-finance?schemes=1&from=${from}&to=${to}&adBasis=${adBasis}`));}
 }catch(e){if(alive.current)setError(e instanceof Error?e.message:'Ошибка');}finally{if(alive.current)setBusy(false);}}
 async function saveRate(value:RateInput){setSavingRate(true);setBusy(true);setError('');try{
  await request('/api/agents/yandex-finance-rates',value);
  clearFinanceSeries();
  setRateRevision(n=>n+1);
  if(data&&alive.current){
   const fresh:Data=await request(`/api/agents/yandex-finance?schemes=1&from=${data.from}&to=${data.to}&adBasis=${data.adReview.basis}`);
   setData(fresh);
   const target=fresh.rows.find(r=>r.article===value.article);
   const stillMissing=target?.result===null&&target.dataGaps.length>0;
   setProgress(value.valid_from>data.to?'Тариф сохранён с '+value.valid_from+'. Он не меняет выбранный период.':
    stillMissing?'Тариф сохранён. Прибыль пока не полная: '+target.dataGaps.join('; '):
    'Тариф сохранён. Финансовый расчёт и графики обновлены.');
  }
 }catch(e){if(alive.current)setError(e instanceof Error?e.message:'Ошибка сохранения');}
 finally{if(alive.current){setSavingRate(false);setBusy(false);}}}
 async function toggleStatus(master:string,checked:boolean){setStatusSaving(true);setError('');try{await request('/api/agents/yandex-finance-status',{master_code:master,discontinued:checked});if(alive.current)setData(current=>current?{...current,rows:current.rows.map(r=>r.master_code===master?{...r,discontinued:checked}:r)}:current);}catch(e){if(alive.current)setError(e instanceof Error?e.message:'Не удалось сохранить статус');}finally{if(alive.current)setStatusSaving(false);}}
 async function saveManager(article:string,manager:string){await request('/api/agents/yandex-finance-manager',{article,manager});if(data)setData(await request(`/api/agents/yandex-finance?schemes=1&from=${data.from}&to=${data.to}&adBasis=${data.adReview.basis}`));}
 function exportFinancialResult(){
  if(!data)return Promise.resolve();
  const rows=data.rows.map(r=>({"Код товара":r.master_code,"КМ":r.manager,"Артикул":r.article,"Товар":r.name,
   "Прибыль от продаж, ₽":r.result===null?null:r.result/100,"Выручка, ₽":r.income/100,"Прибыль за рассчитанные дни (предв.), ₽":r.knownDaily==null?null:r.knownDaily/100,
   "Реклама, ₽":-r.advertising/100,"ДРР, %":r.drr===null?null:r.drr*100,"Хранение, ₽":-r.storage/100,
   "Заказы, шт":r.orders,"Отмены, шт":r.cancelledTotal,"Выкупы, шт":r.buyouts,
   "Себестоимость, ₽":r.cogs===null?null:-r.cogs/100,"Себестоимость, ₽/шт":r.unitCost===null?null:r.unitCost/100,
   "ТК Маяк, ₽":r.mayak===null?null:-r.mayak/100,"ТК Маяк, ₽/шт":r.mayakUnit===null?null:r.mayakUnit/100,
   "Чего не хватает":r.dataGaps.join("; "),...Object.fromEntries(rules.map(([name])=>[name+", ₽",-(r.expenses[name]??0)/100]))}));
  return downloadFinanceWorkbook(`ЯМ_финрез_${data.from}_${data.to}.xlsx`,[
   {name:"Финансовый результат",rows},
   {name:"Итоги",rows:[{"Период с":data.from,"Период по":data.to,"Реклама по дате":data.adReview.basis==="order"?"Заказа":"Услуги","Прибыль от продаж, ₽":data.totals.result===null?null:data.totals.result/100,
    "Прибыль за рассчитанные дни с общими расходами (предв.), ₽":data.knownDailyProfit==null?null:data.knownDailyProfit/100,
    "Выручка, ₽":data.totals.income/100,"Реклама, ₽":-data.totals.advertising/100,"Хранение, ₽":-data.totals.storage/100,
    "Заказы, шт":data.totals.orders,"Выкупы, шт":data.totals.buyouts,"Артикулов":data.rows.length}]}
  ]);
 }
 function exportMissingData(){
  if(!data)return Promise.resolve();
  const missing=data.rows.filter(r=>r.dataGaps.length>0||!r.master_code||r.manager==="Не назначен");
  return downloadFinanceWorkbook(`ЯМ_недостающие_данные_${data.from}_${data.to}.xlsx`,[
   {name:"Недостающие данные",rows:missing.map(r=>({"Код товара":r.master_code,"Артикул":r.article,"Товар":r.name,
    "КМ":r.manager==="Не назначен"?"":r.manager,"Себестоимость, ₽/шт":r.unitCost===null?null:r.unitCost/100,
    "ТК Маяк, ₽/шт":r.mayakUnit===null?null:r.mayakUnit/100,"Чего не хватает":r.dataGaps.join("; "),
    "Период с":data.from,"Период по":data.to,"Статус прибыли":r.result===null?"Не рассчитана":"Рассчитана"}))}
  ]);
 }
 const missingSources=data?.sourceAudit.filter(x=>x.status!=='present')??[];
 const optionalSheetsWarning=Boolean(data?.report.error?.startsWith('Предупреждение: ЯМ не включил листы услуг:'));
 const sourceName=(name:string)=>name.startsWith('Платное хранение')?'Платное хранение':name;
 return <div className="ozf-layout">
 <section className="ozf-panel ozf-filters">
   <label>Период<PeriodPicker label="Финансы Яндекс Маркета" period={period} yesterday={defaultTo}
     disabled={busy} onChange={setPeriod} /></label>
   <label>Учёт рекламы<select className="ozf-btn" value={adBasis} disabled={busy} onChange={ev=>setAdBasis(ev.target.value==='order'?'order':'service')}><option value="service">По дате услуги</option><option value="order">По дате заказа</option></select></label><button className="ozf-btn ozf-primary" onClick={load} disabled={busy}>Сформировать</button><button className="ozf-btn" onClick={sync} disabled={!mayWrite || busy}>Загрузить / продолжить из ЯМ</button><button className="ozf-btn" disabled={!mayWrite || adBusy} onClick={async()=>{setAdBusy(true);setAdStatus('Загружаем рекламные отчёты…');try{const r=await fetch('/api/agents/yandex-finance-campaigns-cron',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from,to})}),j=await r.json();setAdStatus(r.ok?'Реклама ЯМ '+from+' — '+to+': '+String(j.phase??'обработка')+'; готово за запуск: '+String(j.finished??0):'Ошибка рекламы: '+String(j.error??r.status));}catch(e){setAdStatus(String(e))}finally{setAdBusy(false)}}}>{adBusy?'Выгружаем рекламу…':'Продолжить рекламу ЯМ'}</button><span role="status">{adStatus}</span><span role="status">{busy?'Загрузка… ':''}{progress}</span></section>
 {error&&<p role="alert" className="ymf-warning">{error}</p>}
 {data&&<>
 <AdvertisingDetails review={data.adReview}/>
 {data.coverage_warning&&<p className="ymf-warning" role="alert">{data.coverage_warning}</p>}
 {data.report.error&&!optionalSheetsWarning&&<p className="ymf-warning" role="status">{data.report.error}</p>}
 <p className="ozf-report-period">Показан период: <b>{data.from} — {data.to}</b> включительно. Кэш: {data.report.completed_at?new Date(data.report.completed_at).toLocaleString('ru-RU',{timeZone:'Asia/Krasnoyarsk'}):'—'} (Красноярск).</p>

 
 <details className="ozf-panel ozf-collapsible-register">
  <summary><strong>Проверка всех источников доходов и расходов ЯМ · {data.sourceAudit.filter(x=>x.status==='present').length}/{data.sourceAudit.length} с операциями{missingSources.length?' · '+missingSources.length+' требуют сверки':''}</strong></summary><div className="ozf-register-content">
  {missingSources.length>0&&<p className="ymf-warning" role="status">Источники требуют сверки: {missingSources.map(x=>sourceName(x.name)).join('; ')}. Отсутствующие статьи доходов/расходов не подтверждены нулём. Если в кабинете есть начисления по этим услугам, их нужно сверить с отчётом.</p>}
  <p>Яндекс Маркет может не включать отдельные листы услуг в конкретную выгрузку. В таблице показаны операции, фактически найденные или сохранённые из предыдущих отчётов. Из исходных отчётов выделены операции с датами за пределами выбранного периода. Они не включены в итог повторно и не исчезли из сохранённого источника.</p>
  <div className="ozf-scroll"><table className="ozf-table"><thead><tr><th>Статья</th><th>Источник</th><th>Строк в периоде</th><th>Сумма в периоде</th><th>Строк вне периода</th><th>Сумма вне периода</th><th>Статус</th></tr></thead><tbody>
   {data.sourceAudit.map(x=><tr key={x.name}><td>{sourceName(x.name)}</td><td>{x.kind==='income'?'Доход':'Расход'}</td><td>{x.rows||'—'}</td>
    <td>{x.amount===null?'Не подтверждено':money(x.amount)}</td>
    <td>{x.excludedRows||'—'}</td><td>{x.excludedAmount===null?'—':money(x.excludedAmount)}</td>
    <td>{x.status==='present'?'Есть операции':x.status==='preserved'?'Сохранено из предыдущего подтверждённого отчёта':'Нет листа/операций в отчёте'}</td></tr>)}
  </tbody></table></div></div>
 </details>
 <OrderFulfillmentPanels market="yandex" from={data.from} to={data.to} report={data} provided={data.fulfillment}/>
 <YandexFinanceTable data={data} onSave={saveRate} saving={savingRate} onToggle={toggleStatus} statusSaving={statusSaving} onManager={saveManager} rateRevision={rateRevision} reportActions={<div className="ozf-report-actions"><button className="ozf-btn" onClick={()=>void exportFinancialResult()}>Скачать</button><button className="ozf-btn" onClick={()=>void exportMissingData()}>Недостающие данные XLSX · {data.rows.filter(r=>r.dataGaps.length>0||!r.master_code||r.manager==="Не назначен").length}</button></div>}/>
 <section className="ozf-panel" id="ymf-unallocated"><h2>Нераспределённые расходы</h2><AccrualBreakdownList
   items={Object.entries(data.common).map(([name,amount])=>({name,amount,daily:data.commonDetails?.[name]??[]}))} market="yandex" from={data.from} to={data.to}
   total={data.totals.common} totalLabel="Итого" minorUnits invert/></section>

 </>}
 </div>;
}
