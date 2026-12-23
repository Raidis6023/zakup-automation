'use client';
import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {useFinanceScope,useFinanceState} from './finance-view';
import {ChartSwitch,FinanceChartPanel} from './FinancePanel';
import BiChart from './BiChart';
import {dailyChanges,percentageComposition,type FinanceMetric,type FinancePoint} from './finance-series';
import {prepareFinanceSeries} from './finance-series-cache';
export {amounts} from './finance-series';
export type {FinanceMetric} from './finance-series';
function DayRegister({points}:{points:FinancePoint[]}){
 const [selected,setSelected]=useState('');
 const state=(p:FinancePoint)=>p.v.profit==null?'Нет итога':p.adUnconfirmed?'Сверка рекламы':p.provisional?'Предварительно':'Рассчитано';
 const pending=points.filter(p=>p.v.profit==null||p.adUnconfirmed||p.provisional);
 const current=points.find(p=>p.day===selected)??pending[0]??points.at(-1);
 if(!current)return null;
 const metrics:FinanceMetric[]=['revenue','profit','advertising','orders','buyouts'];
 return <details className="finance-days">
  <summary>Проверка по дням · {points.length} дн. · {pending.length?'Требуют сверки — '+pending.length:'Все дни рассчитаны'}</summary>
  <div className="finance-days-grid">{points.map(p=>
   <button key={p.day} type="button" aria-pressed={p.day===current.day} data-pending={state(p)!=='Рассчитано'}
    onClick={()=>setSelected(p.day)}><b>{p.day.slice(8)}.{p.day.slice(5,7)}</b>{state(p)}</button>)}</div>
  <div className="finance-day-detail" aria-live="polite">
   <strong>{current.day.split('-').reverse().join('.')} · {state(current)}</strong>
   {metrics.map(metric=>{
    const value=current.v[metric],unit=metric==='orders'||metric==='buyouts'?' шт.':' ₽';
    return <span key={metric}>{names[metric]} <b>{value==null?'—':value.toLocaleString('ru-RU',{maximumFractionDigits:2})+unit}</b></span>;
   })}
  </div>
 </details>;
}

const names={orders:'Заказы',buyouts:'Выкупы',revenue:'Выручка',profit:'Прибыль от продаж',marketplace:'Затраты МП',advertising:'Реклама',inbound:'Себестоимость + ТК Маяк'};
const colors={orders:'#3671c8',buyouts:'#8660c0',revenue:'#198275',profit:'#bc6232',advertising:'#ae4178'};
const metricKeys=['orders','buyouts','revenue','profit','advertising'] as const;
const structureKeys=['profit','advertising','inbound','marketplace'] as const;
const structureColors={profit:'#26856b',advertising:'#ad5a21',inbound:'#466fb8',marketplace:'#6b508c'};
const metricUnit=(key:FinanceMetric)=>key==='orders'||key==='buyouts'?'шт.':'₽';
export default function FinanceDynamics({marketplace,from,to,offer,offers,selected='orders',revision='',source,provided,expectedProfit=null,compact=false,overview=false,children}:{marketplace:'ozon'|'yandex'|'wb';from:string;to:string;offer?:string;offers?:string[];selected?:FinanceMetric;revision?:string;source?:object|null;provided?:FinancePoint[];expectedProfit?:number|null;compact?:boolean;overview?:boolean;children?:ReactNode}){
 const scope=useFinanceScope();
 const initial={selected,metrics:[selected] as FinanceMetric[],flow:false};
 const [choice,setChoice]=useFinanceState(overview?'chart':null,initial);
 // A click on an existing KPI shortcut changes the requested metric.
 if(choice.selected!==selected)setChoice(initial);
 const {metrics,flow}=choice;
 const setFlow=(next:boolean)=>setChoice({...choice,flow:next});
 const setMetrics=(update:(keys:FinanceMetric[])=>FinanceMetric[])=>
   setChoice(current=>({...current,metrics:update(current.metrics)}));
 const chosen=metricKeys.filter(k=>metrics.includes(k));
 const offerKey=offers?.slice().sort().join('\0');
 const key=JSON.stringify([marketplace,from,to,revision,offer,offerKey]);
 const [daily,setDaily]=useFinanceState<{key:string;source?:object|null;points:FinancePoint[]}|null>(
   overview?'daily':null,null
 );
 const points=provided??(daily?.key===key&&daily.source===source?daily.points:null);
 const [failure,setFailure]=useState<{key:string;source?:object|null;message:string}|null>(null);
 const error=failure?.key===key&&failure.source===source?failure.message:'';
 useEffect(()=>{
   if(points||!from||!to)return;
   let live=true;
   prepareFinanceSeries(marketplace,from,to,scope+':'+revision).then(bundle=>{
     if(live)setDaily({key,source,points:dailyChanges(bundle,marketplace,offer,offerKey?.split('\0'))});
   }).catch(e=>{if(live)setFailure({key,source,message:e.message})});
   return ()=>{live=false};
 },[marketplace,from,to,offer,offerKey,revision,scope,key,source,points,setDaily]);
 const keys=flow?structureKeys:chosen;
 const plot=useMemo(()=>(points??[]).map(p=>({day:p.day,values:flow?percentageComposition(p.composition??p.v):p.v})),[points,flow]);
 const incomplete=Boolean(points&&points.some(p=>p.v.profit===null));
 const actual=points&&!incomplete?points.reduce((s,p)=>s+Math.round(p.v.profit!*100),0)/100:null;
 const mismatch=!incomplete&&expectedProfit!==null&&actual!==null&&Math.round(actual*100)!==Math.round(expectedProfit*100);
 const hasValue=Boolean(plot.some(p=>keys.some(k=>p.values[k]!=null)));
 const hasGaps=Boolean(plot.some(p=>keys.some(k=>p.values[k]==null)));
 const provisionalFlow=Boolean(flow&&points?.some(p=>p.provisional));
 const incompletePerformance=Boolean(flow&&marketplace==='ozon'&&points?.some(p=>p.adUnconfirmed));
 const unavailable=Boolean(points&&!hasValue);
 const labelFor=(key:FinanceMetric)=>marketplace==='ozon'&&key==='revenue'?'Выручка по начислениям':marketplace==='wb'&&key==='revenue'?'Оборот WB по полной цене':names[key];
 const controls=<div className="ozf-metric-controls"><div role="group" aria-label="Показатели на графике" className="ozf-metric-options">
   {metricKeys.map(k=><label key={k}><input type="checkbox" checked={metrics.includes(k)}
     onChange={()=>setMetrics(old=>old.includes(k)?old.filter(item=>item!==k):[...old,k])}/>{names[k]}</label>)}
   </div></div>;
 const bars=structureKeys.map(key=>({key,label:names[key],color:structureColors[key]}));
 const lines=chosen.map(key=>({key,label:labelFor(key),color:colors[key],unit:metricUnit(key)}));
 const gapNote=hasGaps&&hasValue?"Часть дней не содержит достаточных данных для выбранной метрики. Пропуски не заменены нулём.":undefined;
 const chart=<>{error?<p className="ozf-error" role="alert">{error==='Failed to fetch'?'Не удалось получить данные графиков. Проверьте соединение и обновите расчёт.':error}</p>:!points?<div className="bi-skeleton" role="status">Подготавливаем весь период…</div>:!flow&&chosen.length===0?<p className="bi-note">Выберите хотя бы один показатель.</p>:unavailable?<p className="ozf-error" role="alert">Для выбранного графика пока нет подтверждённых данных.</p>:<>
  {mismatch&&<p className="ozf-notice" role="status">Дневная прибыль пока не сверена с итогом периода: сумма по дням {new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(actual!)} ₽, итог {new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(expectedProfit!)} ₽, расхождение {new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(actual!-expectedProfit!)} ₽. График доступен для анализа, но суммы пока нельзя считать сверенными.</p>}
  {!overview&&gapNote&&<p className="bi-note">{gapNote}</p>}
  {!flow&&chosen.includes('profit')&&points?.some(p=>p.provisional)&&<p className="bi-note">Прибыль по отдельным дням предварительная: показана известная часть расчёта, не окончательный финансовый итог.</p>}
  {provisionalFlow&&<p className="bi-note">Структура предварительная: доли рассчитаны только из известных величин. Отсутствующие статьи не заменены нулями; 100% здесь не означает полный финансовый результат.</p>}
  {marketplace==='ozon'&&flow&&<p className="bi-note">Реклама в структуре: фактические доступные расходы кампаний по дате показов, при отсутствии истории показываются начисления Seller. Эти суммы справочные и не вычитаются повторно из прибыли. Остальные доли предварительные до сверки бухгалтерских дат.{incompletePerformance?' История кампаний ещё неполная.':''}</p>}
  {!flow&&chosen.includes('advertising')&&<p className="bi-note">{
   marketplace==='wb'?'Расходы на кампании WB по датам показов.'
    :marketplace==='yandex'?'Рекламные начисления из финансового отчёта Яндекс Маркета.'
    :'Расходы кампаний Ozon по датам показов. При отсутствии статистики используются рекламные начисления Seller.'
  }</p>}
  {flow?<BiChart points={plot} series={bars}
    unit="%" fit={overview} stacked compact={compact} insidePercent label="Доли затрат и прибыли по дням"/>
  :<>
   {!overview&&chosen.length>1&&<div className="bi-legend">{lines.map(s=><span key={s.key}>
    <i style={{background:s.color}} aria-hidden="true"/>{s.label}
   </span>)}</div>}
   <BiChart points={plot} series={lines}
    unit={metricUnit(chosen[0])} fit={overview} compact={compact}
    lineOnly label={chosen.length===1?labelFor(chosen[0]):"Показатели по дням"}/>
  </>}
 </>}</>;
 if(overview)return <FinanceChartPanel stacked={flow} onSwitch={setFlow} controls={controls}
   series={flow?bars:lines} note={gapNote}>
   {chart}
   {points&&<DayRegister points={points}/>}
   {children}
 </FinanceChartPanel>;
 return <section className="ozf-dynamics">
  <ChartSwitch stacked={flow} onSwitch={setFlow}/>
  {!flow?controls:<div className="bi-title">
   <h3>Структура затрат и результата</h3>
   <div className="bi-legend ozf-structure-legend">{bars.map(s=><span key={s.key}>
    <i style={{background:s.color}} aria-hidden="true"/>{s.label}
   </span>)}</div>
  </div>}
  {chart}
 </section>;
}
