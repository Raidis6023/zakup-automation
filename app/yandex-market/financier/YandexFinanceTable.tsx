'use client';
import { finance } from "@/lib/workspace/policy";
import {useWork} from "@/app/WorkAccess";
import { displayNumber } from "@/lib/number-display";
import {useFinanceState} from '../../components/finance/finance-view';
import { AbcRank, AbcToggle, useAbcColumn } from "../../components/finance/FinanceAbc";
import { DateField } from "@/app/ui/WorkspaceDateFields";
import { FINANCE_TARIFF_EFFECTIVE_FROM } from "@/lib/finance-tariff-date";
import FinanceDynamics,{type FinanceMetric} from '../../components/finance/FinanceDynamics';
import CostPerUnitComparison from '../../components/finance/CostPerUnitComparison';
import type {FinancePoint} from '../../components/finance/finance-series';
import CopyArticle from '../../components/finance/CopyArticle';
import {Fragment,useMemo,useState,type ReactNode} from 'react';
import FinancePanel from '../../components/finance/FinancePanel';
import {knownSum,ratioTotal,uniqueStock} from '../../../lib/finance-totals';
import dynamic from 'next/dynamic';
const CampaignCharts=dynamic(()=>import('../../ozon/financier/CampaignCharts'));
import ManagerEditor from './ManagerEditor';
import type {readFinance} from '../../../lib/yandex/finance-cache';
type Data=NonNullable<Awaited<ReturnType<typeof readFinance>>>;
type Row=Data['rows'][number];
export type RateInput={master_code:string|null;article:string;valid_from:string;cost:string;mayak:string;expected_version:number|null};
const money=(n:number|null,unit=false)=>displayNumber(n==null?null:n/100,unit?"unitExpense":"amount","₽");
const amount=(n:number|null)=>displayNumber(n==null?null:n/100,"amount");
const qty=(n:number|null)=>displayNumber(n,"count");
const pct=(n:number|null)=>displayNumber(n,"percent","%",{ratio:true});
const tone=(n:number|null)=>n==null||n===0?'':n<0?'ozf-bad':'ozf-good';
const adTone=(n:number|null)=>n==null?'':n>.11?'ozf-bad':n>=.10?'ozf-caution':'';
const totalStock=(r:Row)=>[r.marketplaceStock,r.mainStock,r.oxStock].every(v=>v!==null)?Number(r.marketplaceStock)+Number(r.mainStock)+Number(r.oxStock):null;
const defs=[['master_code','Код товара'],['manager','КМ'],['article','Артикул'],['result','Прибыль от продаж'],['income','Выручка'],['advertising','Реклама, ₽'],['drr','ДРР'],['storage','Хранение, ₽'],['orders','Заказы'],['cancelledTotal','Отмены и невыкупы*'],['buyouts','Выкупы'],['roas','ROAS'],['inTransit','Товары в пути'],['transitRevenue','Выручка с товарами в пути'],['transitDrr','ДРР с товарами в пути'],['marketplaceStock','Остатки ЯМ'],['inCrossdock','В пути на склады'],['mainStock','Аведэкс основной'],['oxStock','Аведэкс ОХ'],['totalStock','Итого остатки'],['profitPerUnit','Прибыль/ед.'],['mayak','ТК Маяк, ₽'],['inChina','В пути из Китая'],['abc','ABC'],['discontinued','Выведено из продажи']] as const;
type Key=typeof defs[number][0];
function MissingRateRow({row,day,saving,onSave}:{row:Row;day:string;saving:boolean;onSave:(value:RateInput)=>Promise<void>}){
 const mayWrite=finance(useWork(),"yandex_market",true);

 const [cost,setCost]=useState(row.unitCost==null?'':String(row.unitCost/100).replace('.',','));
 const [mayak,setMayak]=useState(row.mayakUnit==null?'':String(row.mayakUnit/100).replace('.',','));
 return <tr><td>{row.article}</td><td>{row.master_code??'Без ЕНОТ — тариф сохранится для артикула'}</td><td>{row.dataGaps.join('; ')}</td><td><input disabled={!mayWrite} aria-label={'Себестоимость '+row.article} inputMode="decimal" value={cost} onChange={e=>setCost(e.target.value)} placeholder="Себес, ₽"/></td><td><input disabled={!mayWrite} aria-label={'ТК Маяк '+row.article} inputMode="decimal" value={mayak} onChange={e=>setMayak(e.target.value)} placeholder="ТК Маяк, ₽"/></td><td><button className="ozf-btn ozf-primary" disabled={!mayWrite || saving||cost.trim()===''||mayak.trim()===''} onClick={()=>void onSave({master_code:row.master_code,article:row.article,valid_from:day,cost,mayak,expected_version:row.rateHistory.find(h=>h.valid_from===day)?.version??null})}>{saving?'Сохраняем…':'Сохранить и пересчитать'}</button></td></tr>;
}
export default function YandexFinanceTable({data,onSave,saving,onToggle,statusSaving,onManager,rateRevision,reportActions}:{data:Data;reportActions?:ReactNode;onSave:(value:RateInput)=>Promise<void>;saving:boolean;onToggle:(master:string,checked:boolean)=>Promise<void>;statusSaving:boolean;onManager:(article:string,manager:string)=>Promise<void>;rateRevision:number}){
 const mayWrite=finance(useWork(),"yandex_market",true);

 const [graphMetric,setGraphMetric]=useFinanceState<FinanceMetric>("graphMetric","orders");
 const [search,setSearch]=useFinanceState("search",""),[sort,setSort]=useFinanceState<{key:Key;dir:1|-1}>("sort",{key:'result',dir:-1}),[expanded,setExpanded]=useState<string|null>(null);
 const [showAbc, toggleAbc] = useAbcColumn(sort.key, () => setSort({ key: "result", dir: -1 }));
 const columns = defs.filter(([key]) => showAbc || key !== "abc");
 const [effective,setEffective]=useState<string>(FINANCE_TARIFF_EFFECTIVE_FROM);
 const [cost,setCost]=useState(''),[mayak,setMayak]=useState('');
 const abc=useMemo(()=>{const list=data.rows.filter(r=>r.income>0).slice().sort((a,b)=>b.income-a.income),total=list.reduce((s,r)=>s+r.income,0),out=new Map<string,string>();let running=0;for(const r of list){out.set(r.article,running/total<.8?'A':running/total<.95?'B':'C');running+=r.income;}return out;},[data.rows]);
 function value(r:Row,key:Key):string|number|null{if(key==='abc')return abc.get(r.article)??null;if(key==='totalStock')return totalStock(r);const v=r[key];return typeof v==='boolean'?Number(v):v;}
 const display=data.rows.filter(r=>(r.manager+' '+r.article+' '+r.name+' '+(r.master_code??'')).toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru'))).slice().sort((a,b)=>{const av=value(a,sort.key),bv=value(b,sort.key);if(av===null)return bv===null?0:1;if(bv===null)return -1;return (typeof av==='string'||typeof bv==='string'?String(av).localeCompare(String(bv),'ru'):av-bv)*sort.dir;});
 const current=data.rows.find(r=>r.article===expanded);
 function setRateFields(r:Row,day:string){const history=r.rateHistory.find(x=>x.valid_from<=day);setCost(history?.cost_cents==null?'':String(history.cost_cents/100).replace('.',','));setMayak(history?.mayak_cents==null?'':String(history.mayak_cents/100).replace('.',','));}
 function choose(r:Row){if(expanded===r.article){setExpanded(null);return;}setExpanded(r.article);setRateFields(r,effective);}
 const sum=(f:(r:Row)=>number|null)=>{const values=data.rows.map(f);return values.some(x=>x===null)?null:values.reduce<number>((a,b)=>a+(b??0),0);};
 const roasTotal=ratioTotal(data.rows,r=>r.result,r=>Math.abs(r.advertising));
 const transitDrrTotal=ratioTotal(data.rows,r=>Math.abs(r.advertising),r=>r.transitRevenue);
 const profitUnitTotal=ratioTotal(data.rows,r=>r.result,r=>r.buyouts);
 const stockKey=(r:Row)=>r.master_code??r.article;
 const ownMain=uniqueStock(data.rows,stockKey,r=>r.mainStock),ownOx=uniqueStock(data.rows,stockKey,r=>r.oxStock),china=uniqueStock(data.rows,stockKey,r=>r.inChina),marketStock=knownSum(data.rows,r=>r.marketplaceStock);
 const balance=[ownMain,ownOx,marketStock].every(x=>x!==null)?Number(ownMain)+Number(ownOx)+Number(marketStock):null;
 const kpis=[{name:'Прибыль от продаж',value:money(data.totals.result),tone:tone(data.totals.result)},{name:'Выручка',value:money(data.totals.income),tone:'ozf-good'},{name:'Рентабельность',value:displayNumber(data.totals.profitability,"profitability","%",{ratio:true}),tone:tone(data.totals.profitability)},{name:'Реклама',value:money(-data.totals.advertising),tone:data.totals.advertising?'ozf-bad':''},{name:'Платное хранение',value:money(-data.totals.storage),tone:data.totals.storage?'ozf-bad':''},{name:'Положительные позиции',value:qty(data.totals.positive),tone:'ozf-good'},{name:'Отрицательные позиции',value:qty(data.totals.negative),tone:data.totals.negative?'ozf-bad':''}];
 const missingRates=data.rows.filter(r=>r.result===null&&r.dataGaps.some(g=>/себестоим|тк маяк/i.test(g)));
 const blocked=data.rows.filter(r=>r.result===null);
 const notes=data.rows.filter(r=>r.result!==null&&(r.dataGaps.length>0||!r.master_code||r.manager==="Не назначен"));
 const pendingOrders=new Set(blocked.flatMap(r=>r.dataGaps.flatMap(g=>g.match(/стадия отмены FBS заказа (\d+)/)?.slice(1)??[])));
 const dailyPoints=useMemo<FinancePoint[]>(()=>data.daily.map(d=>{
  const amounts={
   orders:d.orders,buyouts:d.buyouts,revenue:d.income/100,profit:d.result===null?null:d.result/100,
   marketplace:d.composition?.marketplace==null?null:d.composition.marketplace/100,
   advertising:d.advertising==null?null:d.advertising/100,
   inbound:d.composition===null?null:d.composition.inbound/100
  };
  return {day:d.day,v:amounts,composition:d.composition?{
   ...amounts,revenue:d.composition.income/100,profit:d.composition.profit/100,
   advertising:d.composition.advertising==null?null:d.composition.advertising/100
  }:undefined,provisional:d.compositionPartial};
 }),[data.daily]);
 return <>
 <FinancePanel kind="summary" id="ymf-results" actions={<>
  {reportActions}<a className="ozf-btn ozf-jump" href="#ymf-unallocated">Нераспределённые расходы ↓</a>
 </>}>
 <div className="ozf-kpi-grid">{kpis.map(k=><div className={'ozf-kpi '+k.tone} key={k.name}>{['Выручка','Прибыль от продаж'].includes(k.name)?<button type="button" className="ozf-kpi-link" onClick={()=>setGraphMetric(k.name==='Выручка'?'revenue':'profit')}>{k.name}</button>:<span>{k.name}</span>}<strong>{k.value}</strong></div>)}</div>

 {data.totals.result===null&&data.knownDailyProfit!=null&&<p className="ozf-notice">Предварительная прибыль за рассчитанные дни по каждому артикулу с учётом общих расходов · <b>{money(data.knownDailyProfit)}</b>. Пропущены только дни тех артикулов, для которых не хватает данных.</p>}
 <p className="ozf-notice">Сверка выручки ЯМ: доставленные товары {money(data.totals.deliveredRevenue)}, подтверждённые возвраты по этим заказам −{money(data.totals.refundedRevenue)} ({qty(data.totals.confirmedReturnUnits)} шт.), отгружено и пока не доставлено {money(data.totals.shippedRevenue)}. Выручка подтверждённых выкупов {money(data.totals.income)}. С отгруженными (справочно) {money(data.totals.income+data.totals.shippedRevenue)}. Невыкупы и отмены других заказов из доставленной выручки повторно не вычитаются. Для сверки с кабинетом сравнивайте одинаковую базу цены и статусы.</p>
 {!!blocked.length&&<details className="ozf-error">
  <summary>Полная прибыль не рассчитана для {blocked.length} артикулов. {pendingOrders.size>0&&<>Неизвестна стадия отмены FBS у {pendingOrders.size} заказов.</>} Показать причины</summary>
  {pendingOrders.size>0&&<p>До сверки с Яндексом расход на упаковку этих заказов не определён. Администратор может повторить сверку в планировщике.</p>}
  {blocked.map(r=><p key={r.article}><strong>{r.article}</strong> · {r.dataGaps.filter(g=>g!=='Нет КМ').join(' · ')}</p>)}
 </details>}
 {!!notes.length&&<details className="ozf-panel">
  <summary>Справочные замечания · {notes.length} · прибыль по этим артикулам рассчитана</summary>
  {notes.map(r=><p key={r.article}>{r.article} · {[...r.dataGaps,...(!r.master_code?['Нет ЕНОТ']:[])].join(' · ')}</p>)}
 </details>}
 {data.totals.result!==null&&!data.dailyReconciled&&<p className="ozf-error">Дневная динамика не сошлась с итогом периода. График временно нельзя использовать для финансовых решений.</p>}
 {!!missingRates.length&&<details className="ozf-panel ozf-missing-report ozf-collapsible-register"><summary><strong>Заполнить себестоимость и ТК Маяк · {missingRates.length}</strong><span>Нажмите, чтобы открыть список</span></summary><div className="ozf-table-scroll"><table className="ozf-table"><thead><tr><th>Артикул</th><th>ЕНОТ</th><th>Чего не хватает</th><th>Себестоимость</th><th>ТК Маяк</th><th>Действие</th></tr></thead><tbody>{missingRates.map(r=><MissingRateRow key={r.article} row={r} day={FINANCE_TARIFF_EFFECTIVE_FROM} saving={saving} onSave={onSave}/>)}</tbody></table></div><p>Тариф действует с {FINANCE_TARIFF_EFFECTIVE_FROM} независимо от выбранного периода. Для полного расчёта заполните оба значения.</p></details>}
 </FinancePanel>
 <FinanceDynamics overview key={graphMetric} marketplace="yandex" from={data.from} to={data.to} selected={graphMetric} provided={dailyPoints} expectedProfit={data.totals.result===null?null:data.totals.result/100}/>
 <FinancePanel kind="products">
 <div className="ozf-section-tools">
   <input className="workspace-search-field" placeholder="ЕНОТ, товар или КМ" aria-label="Поиск товаров" value={search} onChange={e=>setSearch(e.target.value)}/>
   <AbcToggle pressed={showAbc} onToggle={toggleAbc} />
 </div>
 <div className="ozf-financial-scroll" role="region" aria-label="Финансовые результаты ЯМ"><table className="ozf-table ozf-financial-table"><thead><tr>{columns.map(([key,label])=><th key={key}><button className="ozf-sort-control" type="button" onClick={()=>setSort(s=>({key,dir:s.key===key&&s.dir===-1?1:-1}))}>{label}{sort.key===key?(sort.dir===-1?' ↓':' ↑'):' ↕'}</button></th>)}</tr></thead><tbody>
 {display.map(r=><Fragment key={r.article}><tr className={r.discontinued?'ozf-discontinued':''}><td>{r.master_code??'—'}</td><td>{r.manager}</td><td><button className="ozf-article-btn" aria-expanded={expanded===r.article} onClick={()=>choose(r)}>{expanded===r.article?'▾':'▸'} {r.article}</button><CopyArticle article={r.article}/></td><td className={tone(r.result)} aria-description={r.dataGaps.join('; ')}>{r.result===null?'Нет расчёта':money(r.result)}</td><td>{money(r.income)}</td><td className={adTone(r.drr)}>{amount(-r.advertising)}</td><td className={adTone(r.drr)}>{pct(r.drr)}</td><td className={r.storage?'ozf-bad':''}>{amount(-r.storage)}</td><td>{qty(r.orders)}</td><td>{qty(r.cancelledTotal)}</td><td>{qty(r.buyouts)}</td><td className={r.roas===null||r.roas===0?'':r.roas<1?'ozf-bad':'ozf-good'}>{pct(r.roas)}</td><td>{qty(r.inTransit)}</td><td>{money(r.transitRevenue)}</td><td>{pct(r.transitDrr)}</td><td>{qty(r.marketplaceStock)}</td><td>{qty(r.inCrossdock)}</td><td>{qty(r.mainStock)}</td><td>{qty(r.oxStock)}</td><td>{qty(totalStock(r))}</td><td className={tone(r.profitPerUnit)}>{money(r.profitPerUnit,true)}</td><td className="ozf-bad">{amount(r.mayak===null?null:-r.mayak)}</td><td>{qty(r.inChina)}</td>
 {showAbc && <td className="finance-abc-cell"><AbcRank value={abc.get(r.article)} /></td>}
 <td className="ozf-checkbox-cell"><label className="ozf-inline-checkbox" aria-description={r.master_code?'':'Сначала привяжите ЕНОТ в списке артикулов'}><input type="checkbox" checked={r.discontinued} disabled={!mayWrite || !r.master_code||statusSaving} aria-label={'Выведено из продажи: '+r.article} onChange={e=>{if(r.master_code)void onToggle(r.master_code,e.target.checked);}}/><span className="ozf-checkbox-caption">{r.discontinued?'Да':'Нет'}</span></label></td></tr>
 {expanded===r.article&&<tr className="ozf-expanded-row"><td colSpan={columns.length}><div className="ozf-expanded-content"><div className="ozf-pinned-article"><strong>{r.article}</strong><CopyArticle article={r.article}/></div><p>{r.name}</p><p className="ozf-notice">«Операций» показывает количество событий, а не размер списания. Отмена или невыкуп могут иметь количество 1 и сумму 0 ₽: это не денежное начисление. Нулевые строки без событий скрыты, подтверждённые расходы остаются в детализации.</p><div className="ozf-income-unit-grid"><div><table className="ozf-breakdown-table"><thead><tr><th>Статья</th><th>Категория</th><th>Операций</th><th>Сумма, ₽</th></tr></thead><tbody>{r.result===null&&<tr className="ozf-missing-explainer"><td colSpan={4}>Прибыль не рассчитана: {r.dataGaps.join('; ')}.</td></tr>}{r.details.filter(d=>d.amount===null||d.amount!==0||(d.count??0)>0).map((d,i)=><tr key={d.name+i}><td>{d.name}</td><td>{d.category}</td><td>{qty(d.count)}</td><td className={tone(d.amount)} aria-description={d.amount===0&&(d.count??0)>0?'Событие учтено, но денежного начисления или списания по нему нет':undefined}>{money(d.amount)}</td></tr>)}<tr className="ozf-breakdown-total"><td>Прибыль от продаж</td><td>Итог</td><td>—</td><td className={tone(r.result)}>{money(r.result)}</td></tr></tbody></table></div><CostPerUnitComparison market="Яндекс Маркет" units={r.buyouts} items={r.details.filter(x=>x.amount===null||x.amount<0).map(x=>({name:x.name,amount:x.amount===null?null:-x.amount/100}))}/></div>
 <details className="ymf-rate-edit"><summary>{r.article} · КМ, себестоимость и ТК Маяк</summary><ManagerEditor article={r.article} value={r.manager} onSave={onManager}/><h3>Цена закупа и ТК Маяк</h3><p>{r.master_code?'Изменения действуют на всех площадках для ЕНОТ '+r.master_code+'.':'Тарифы для этого артикула: ЕНОТ ещё не привязан.'} История по другим датам сохраняется.</p><div className="ymf-rate-fields"><label>Тарифы действуют с<DateField  value={effective} onChange={e=>{setEffective(e.target.value);if(current)setRateFields(current,e.target.value);}}/></label><label>Цена закупа, руб<input disabled={!mayWrite} inputMode="decimal" value={cost} onChange={e=>setCost(e.target.value)} placeholder="Не задана"/></label><label>ТК Маяк, ₽/шт<input disabled={!mayWrite} inputMode="decimal" value={mayak} onChange={e=>setMayak(e.target.value)} placeholder="Не задан"/></label><button className="ozf-btn ozf-primary" disabled={!mayWrite || saving} onClick={()=>void onSave({master_code:r.master_code,article:r.article,valid_from:effective,cost,mayak,expected_version:r.rateHistory.find(h=>h.valid_from===effective)?.version??null})}>{saving?'Сохраняем…':'Сохранить изменения'}</button></div>{effective>data.to&&<p className="ozf-caution">Дата действия позже выбранного периода. Эти тарифы будут использоваться в следующих отчётах. Чтобы пересчитать текущий период, установи дату не позднее {data.from}.</p>}
 {effective>data.from&&effective<=data.to&&<p className="ozf-caution">Тариф с {effective} пересчитает только заказы начиная с этой даты; более ранние продажи используют историческую себестоимость.</p>}<p>Для изменения расчёта за выбранный период укажи дату начала действия внутри этого периода или раньше. Пустое поле означает «не задано», 0 — нулевой расход.</p><details><summary>История тарифов</summary><table className="ozf-breakdown-table"><thead><tr><th>Действуют с</th><th>Цена закупа, руб</th><th>ТК Маяк, ₽/шт</th></tr></thead><tbody>{r.rateHistory.map(h=><tr key={h.valid_from}><td>{h.valid_from}</td><td>{displayNumber(h.cost_cents==null?null:h.cost_cents/100,"purchasePrice")}</td><td>{displayNumber(h.mayak_cents==null?null:h.mayak_cents/100,"unitExpense")}</td></tr>)}</tbody></table></details></details>
 <FinanceDynamics marketplace="yandex" from={data.from} to={data.to} offer={r.article} revision={String(rateRevision)}/><CampaignCharts marketplace="yandex" offer={r.article} from={data.from} to={data.to}/></div></td></tr>}</Fragment>)}
 {!display.length&&<tr><td colSpan={columns.length}>Нет артикулов по выбранному фильтру.</td></tr>}
 </tbody><tfoot><tr aria-description="Проценты взвешены по суммам. Собственные остатки учтены один раз на ЕНОТ."><td>Итого за период</td><td colSpan={2}>{data.rows.length} артикулов</td><td className={tone(data.totals.result)}>{money(data.totals.result)}</td><td>{money(data.totals.income)}</td><td>{amount(-data.totals.advertising)}</td><td>{pct(data.totals.income>0?data.totals.advertising/data.totals.income:null)}</td><td>{amount(-data.totals.storage)}</td><td>{qty(data.totals.orders)}</td><td>{qty(sum(r=>r.cancelledTotal))}</td><td>{qty(data.totals.buyouts)}</td><td aria-description="Взвешенный ROAS по строкам с известной прибылью">{pct(roasTotal)}</td><td>{qty(sum(r=>r.inTransit))}</td><td>{money(sum(r=>r.transitRevenue))}</td><td>{pct(transitDrrTotal)}</td><td>{qty(marketStock)}</td><td>{qty(sum(r=>r.inCrossdock))}</td><td>{qty(ownMain)}</td><td>{qty(ownOx)}</td><td>{qty(balance)}</td><td>{money(profitUnitTotal,true)}</td><td>{amount(data.rows.every(r=>r.mayak!==null)?-data.totals.mayak:null)}</td><td>{qty(china)}</td>{showAbc && <td className="finance-abc-cell">—</td>}<td>{qty(data.rows.filter(r=>r.discontinued).length)}</td></tr></tfoot></table></div>
 </FinancePanel>
 </>;
}
