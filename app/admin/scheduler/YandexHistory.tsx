"use client";
import {useRef,useState} from "react";
import {clearFinanceSeries} from "../../components/finance/finance-series-cache";
import {invalidateReportView} from "../../manager/report-session";

type Period={from:string;to:string};
type Check=Period & {legacy:number;issues?:{absent:number;sku:number;status:number;date:number;other:number};pending:number;rows:number;days:number;blocked:number;balanced:boolean;incompleteDays:number};
const shift=(date:string,n:number)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);
export default function YandexHistory(){
 const [running,setRunning]=useState(false),[message,setMessage]=useState("");
 const [checks,setChecks]=useState<Check[]>([]);
 const abort=useRef<AbortController|null>(null);
 const [range,setRange]=useState<Period>(()=>{
  const month=shift(new Date(Date.now()+7*3600000).toISOString().slice(0,7)+"-01",-1).slice(0,7);
  return {from:month+"-01",to:month+"-11"};
 });
 async function reconcile(recent:boolean,selected?:Period){
  const denied=new Set<string>();
  const stop=new AbortController();
  abort.current=stop;
  setRunning(true);setChecks([]);setMessage("Проверяем доступные дни…");
  async function request(args:object){
   const response=await fetch("/api/admin/scheduler",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action:"ym_cancellations",...args}),signal:stop.signal});
   const result=await response.json();
   if(!response.ok)throw Error(result.error||"Сверка уже выполняется.");
   for(const source of result.denied??[])denied.add(source);
   return result;
  }
  let checked=0,confirmed=0,schemes=0,days=0;
  const issues:string[]=[];
  try{
   let deliveryInfo="";
   if(recent){
    for(const prior of selected?[false]:[false,true])for(let i=0;;i++){
     if(denied.has("отчёт о доставках"))break;
     setMessage((prior?"Отдельно проверяем прошлый месяц":"Сверяем доставки и схемы")+" · запрос "+(i+1));
     const response=await request({deliveries:true,prior,...selected});
     if(!response.waiting){
      schemes+=response.schemes??0;
      if(response.empty)deliveryInfo+="Яндекс не вернул подтверждённых доставок. Сохранили предыдущие данные. ";
      else if(!prior&&!response.denied)deliveryInfo=response.cached?"Отчёт уже сохранён. ":"Доставок в основном отчёте "+response.deliveries+". ";
      if(response.conflicts)deliveryInfo+="Конфликтов схем "+response.conflicts+". ";
      break;
     }
     if(i>=30)throw Error("Яндекс ещё готовит отчёт. Повторите сверку позже.");
     await new Promise<void>(resolve=>setTimeout(resolve,20000));
     if(stop.signal.aborted)throw Error("Остановлено");
    }
   }
   const dates:string[]=(await request({recent:recent&&!selected})).days
    .filter((d:string)=>!selected||d>=selected.from&&d<=selected.to);
   if(selected){
    const available=new Set(dates);
    for(let day=selected.from;day<=selected.to;day=shift(day,1))if(!available.has(day))issues.push(day);
   }
   const periods:Period[]=[];
   for(const date of dates){
    const prev=periods.at(-1);
    if(prev&&date===shift(prev.from,-1)&&date>=shift(prev.to,-6))prev.from=date;
    else periods.push({from:date,to:date});
   }
   while(periods.length){
    const period=periods.shift()!;
    let after="";
    for(;;){
     setMessage("Сверка "+period.from+" — "+period.to+" · дней "+days+" из "+dates.length+" · проверено заказов "+checked);
     const page=await request({...period,after});
     checked+=page.checked;confirmed+=page.confirmed;schemes+=page.schemes??0;
     if(page.next){
      if(page.next<=after)throw Error("Повтор страницы заказов.");
      after=page.next;continue;
     }
     if(page.split){
      if(period.from===period.to)issues.push(period.from);
      else periods.unshift({from:period.to,to:period.to},{from:period.from,to:shift(period.to,-1)});
     }else{
      days+=page.days;
      setChecks(old=>[...old,{...period,...page}]);
     }
     break;
    }
   }
   const warning=denied.size?"Яндекс отказал в доступе (HTTP 403) · "+[...denied].join(", ")+". Сверка частичная. ":"";
   setMessage(warning+(dates.length?deliveryInfo+"Проверено дней "+days+" из "+dates.length+" · схем доставки "+schemes+" · подтверждений FBS "+confirmed+
    (issues.length?" · не удалось рассчитать "+issues.join(", "):""):"Нет сохранённых отчётов."));
  }catch(e){setMessage(stop.signal.aborted?"Сверка остановлена. Подтверждения сохранены.":e instanceof Error?e.message:"Ошибка сверки");}
  finally{invalidateReportView();clearFinanceSeries();abort.current=null;setRunning(false);}
 }
 return <details className="scheduler-toolbar" style={{display:"block"}}>
  <summary style={{cursor:"pointer"}}>Яндекс Маркет · сверка схем доставки, отмен FBS и пересчёт прибыли</summary>
  <p>Для двух последних месяцев запрашиваем отчёт о доставках с запасом по дате заказа. Исходные операции и тарифы остаются без изменений. Не закрывайте страницу до завершения.</p>
  <div className="scheduler-actions">
   <button type="button" onClick={()=>reconcile(true)} disabled={running}>Сверить доставки и схемы за два месяца</button>
   <button type="button" onClick={()=>reconcile(false)} disabled={running}>Сверить схемы и отмены за всю историю</button>
   <label>С <input type="date" disabled={running} value={range.from} onChange={e=>setRange({...range,from:e.target.value})}/></label>
   <label>По <input type="date" disabled={running} value={range.to} onChange={e=>setRange({...range,to:e.target.value})}/></label>
   <button type="button" onClick={()=>reconcile(true,range)} disabled={running||!range.from||!range.to}>Сверить выбранные даты</button>
   {running&&<button type="button" onClick={()=>abort.current?.abort()}>Остановить</button>}
   <span role="status">{message}</span>
  </div>
  {checks.map(c=><p key={c.to}>{c.from} — {c.to} · рассчитано {c.rows-c.blocked} из {c.rows} артикулов · ожидают подтверждения {c.pending} · без даты доставки {c.legacy} · {c.blocked||c.incompleteDays?"неполных дней "+c.incompleteDays:c.balanced?"итог совпал с суммой дней":"проверьте сумму по дням"}{c.issues&&<><br/>В новом отчёте Яндекса · заказ не найден {c.issues.absent} · другой артикул {c.issues.sku} · другой статус {c.issues.status} · нет даты или количества {c.issues.date} · прочие расхождения {c.issues.other}</>}</p>)}
 </details>;
}
