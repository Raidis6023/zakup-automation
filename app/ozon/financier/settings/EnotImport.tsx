"use client";
import { displayNumber } from "@/lib/number-display";
import {useRef,useState} from "react";
import {clearFinanceSeries} from "../../../components/finance/finance-series-cache";
import {invalidateReportView} from "../../../manager/report-session";
import {loadReport} from "../../../manager/markets";
import {markets,labels,shift} from "../../../manager/report";
import {FINANCE_TARIFF_EFFECTIVE_FROM} from "@/lib/finance-tariff-date";

type Summary={saved:boolean;repeated?:boolean;rates:number;mayak:number;parts:number;
  links:number;hidden:number;skipped:string[];pending:string[];different:string[];newCodes:number;start:string};
type Check={name:string;profit?:string;coverage?:string;notes:string[];sample:string[]};
const rub=(v:number|null)=>displayNumber(v,"unitCost","₽");
export default function EnotImport(){
 const [record,setRecord]=useState<{data:unknown;preview:string;result:Summary}>();
 const [busy,setBusy]=useState("");
 const [error,setError]=useState("");
 const [checks,setChecks]=useState<Check[]>([]);
 const [from,setFrom]=useState<string>(FINANCE_TARIFF_EFFECTIVE_FROM);
 const [to,setTo]=useState(()=>shift(new Date(Date.now()+7*3600000).toISOString().slice(0,10),-1));
 const [summary,setSummary]=useState("");
 const abort=useRef<AbortController|null>(null);
 async function upload(file?:File){
  const apply=!file;
  setError("");setChecks([]);setBusy(apply?"Применяем изменения…":"Проверяем пакет без сохранения…");
  if(file)setRecord(undefined);
  try{
   if(file&&file.size>1900000)throw Error("Пакет превышает допустимый размер.");
   const data=file?JSON.parse(await file.text()):record?.data;
   const response=await fetch("/api/agents/enot-finance",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({data,apply,preview:record?.preview})});
   const result=await response.json();
   if(!response.ok)throw Error(result.error);
   if(result.result.saved){invalidateReportView();clearFinanceSeries();}
   setRecord({data,...result});setFrom(result.result.start);
  }catch(e){setError(e instanceof Error?e.message:"Ошибка загрузки");}
  finally{setBusy("");}
 }
 async function reconcileYandex(){
  if(!from||!to||from>to||shift(from,366)<to){setError("Выберите диапазон до года.");return;}
  const controller=new AbortController();abort.current=controller;
  setChecks([]);setSummary("");setError("");
  let fby=0,fbs=0,unknown=0,other=0,restored=0;
  const unresolved:string[]=[];
  try{
   for(let end=to;end>=from;end=shift(end,-7)){
    const start=shift(end,-6)<from?from:shift(end,-6);
    let after="";
    do{
     setBusy("Сверка ЯМ · "+start+" — "+end);
     const response=await fetch("/api/agents/yandex-program-history",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({from:start,to:end,after}),signal:controller.signal});
     const r=await response.json();
     if(!response.ok)throw Error(r.error);
     if(r.next&&r.next<=after)throw Error("Повтор страницы заказов ЯМ");
     after=r.next;
     fby+=r.fby;fbs+=r.fbs;unknown+=r.unknown;other+=r.other;restored+=r.restored;unresolved.push(...r.unresolved);
     setSummary("Яндекс · Новые подтверждения FBY "+fby+" · FBS "+fbs+" · Другие схемы "+other+" · Без ответа "+unknown+
      " · Восстановлено строк "+restored+(unresolved.length?" · Требуется проверка дней "+unresolved.join(", "):""));
    }while(after);
   }
   setSummary(s=>s+" · Сверка завершена");
  }catch(e){
   setError(controller.signal.aborted?"Сверка прервана. Подтверждения сохранены.":e instanceof Error?e.message:"Ошибка сверки");
  }finally{
   invalidateReportView();clearFinanceSeries();abort.current=null;setBusy("");
  }
 }
 async function recalculate(){
  if(!from||!to||from>to||shift(from,366)<to){setError("Выберите диапазон до года.");return;}
  setChecks([]);setError("");
  const controller=new AbortController();abort.current=controller;
  try{
   for(let day=from;day<=to;day=shift(day,28)){
    const end=shift(day,27)<to?shift(day,27):to;
    for(const market of markets){
     const name=labels[market]+" · "+day+" — "+end;
     setBusy("Пересчёт · "+name);
     try{
      const r=await loadReport(market,{from:day,to:end},controller.signal);
      const incomplete=r.items.filter(i=>i.profit==null);
      const notes=[...r.warnings,...incomplete.map(i=>[i.code,i.article,...i.gaps].filter(Boolean).join(" · "))];
      const sample=r.items.filter(i=>i.buyouts||i.cost||i.mayak).map(i=>
       [i.code||"Без ЕНОТ",i.article,"выкупы "+(i.buyouts??"—"),"себес "+rub(i.cost),"Маяк "+rub(i.mayak),"прибыль "+displayNumber(i.profit,"amount","₽")].join(" · "));
      const row={name,profit:displayNumber(r.totals.profit,"amount","₽"),coverage:(r.items.length-incomplete.length)+" из "+r.items.length,notes,sample};
      setChecks(list=>[...list,row]);
     }catch(e){
      if(controller.signal.aborted)return;
      setChecks(list=>[...list,{name,notes:[e instanceof Error?e.message:"Нет отчёта"],sample:[]}]);
     }
    }
   }
  }finally{abort.current=null;setBusy("");}
 }
 const r=record?.result;
 return <details className="ozf-panel enot-import">
  <summary>ЕНОТ · Общие ставки и пересчёт прибыли</summary>
  <p>Себестоимость и ТК «Маяк» действуют раздельно с указанной даты. Исходные операции сохраняются. Пропуски в тарифах остаются видимыми.</p>
  <fieldset disabled={!!busy}><label>Проверить пакет ЕНОТ <input type="file" accept=".json" onChange={e=>{
   const f=e.target.files?.[0];e.target.value="";if(f)void upload(f);
  }}/></label></fieldset>
  {r&&<div>
   <strong>{r.saved?(r.repeated?"Этот пакет уже применён":"Изменения сохранены"):"Предварительная проверка · без записи"}</strong>
   <p>С {r.start} · Себестоимость {r.rates} · ТК «Маяк» {r.mayak} · Комплекты {r.parts} · Новые ЕНОТ {r.newCodes} · Привязки {r.links} · Скрытые карточки {r.hidden}</p>
   {!!r.pending.length&&<p>Финансовая привязка сохранится отдельно. Проверьте карточки — {r.pending.join(", ")}</p>}
   {!!r.skipped.length&&<p>Пропущены конфликтующие привязки — {r.skipped.join(", ")}</p>}
   {!!r.different.length&&<p>Отличаются сохранённые ставки — {r.different.join(", ")}</p>}
   {!r.saved&&<button className="ozf-btn" disabled={!!busy} onClick={()=>upload()}>Применить проверенный пакет</button>}
  </div>}
  <p>Проверка истории заново считает отчёты по операциям всех трёх площадок за отрезки до 28 дней. При открытии отчёта в другом диапазоне расчёт выполняется заново.</p>
  <fieldset disabled={!!busy}>
   <label>С <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
   <label>По <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
   <button className="ozf-btn" onClick={reconcileYandex}>Сверить заказы Яндекса</button>
   <button className="ozf-btn" onClick={recalculate}>Пересчитать прибыль за период</button>
  </fieldset>
  <p>Сверка запрашивает у Маркета схемы доставки по сохранённым заказам и восстанавливает недостающие строки из проверенных отчётов. После сверки пересчитайте прибыль.</p>
  {summary&&<p>{summary}</p>}
  <div role="status">{busy}{(busy.startsWith("Пересчёт")||busy.startsWith("Сверка ЯМ"))&&<button className="ozf-btn" onClick={()=>abort.current?.abort()}>Остановить</button>}</div>
  {error&&<p role="alert">{error}</p>}
  {checks.map(c=><details key={c.name}>
    <summary>{c.name} · {c.coverage?"Рассчитано "+c.coverage+" · Прибыль "+c.profit:"Нет расчёта"}{c.notes.length?" · Есть замечания":""}</summary>
    {c.notes.map((n,i)=><p key={i}>{n}</p>)}
    {c.sample.map((n,i)=><div key={i}>{n}</div>)}
  </details>)}
 </details>;
}
