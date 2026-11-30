"use client";
import {useCallback,useEffect,useState} from "react";
import Link from "next/link";
type Stage={route:string;label:string;state:string;detail:string;updatedAt:string|null;retryAt:string|null;attempts:number;canRetry:boolean};
type Group={id:string;label:string;isolated:boolean;stages:Stage[]};
type Snapshot={ok:true;day:string;targetDay:string;checkedAt:string|null;online:boolean;blocked:boolean;quarantined:string[];recoveryOpen:boolean;groups:Group[]};
const endpoint="/api/admin/scheduler";
const labels:Record<string,string>={complete:"Завершено",running:"Выполняется",waiting:"Ожидает повтор",failed:"Ошибка",pending:"В очереди",unknown:"Нет данных"};
const time=(v:string|null)=>v?new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Krasnoyarsk",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(new Date(v)):"—";
const day=(v:string)=>v.split("-").reverse().join(".");
export default function SchedulerClient(){
  const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState<string|null>(null),[refreshing,setRefreshing]=useState(false);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    try{
      const res=await fetch(endpoint,{cache:"no-store",signal});
      const payload=await res.json();
      if(!res.ok||payload.ok!==true)throw Error();
      if(!signal?.aborted){setData(payload);setError("");}
    }catch{if(!signal?.aborted)setError("Не удалось получить актуальное состояние планировщика.");}
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    void refresh(controller.signal);
    const timer=setInterval(()=>void refresh(controller.signal),15000);
    return ()=>{clearInterval(timer);controller.abort();};
  },[refresh]);
  async function retry(stage:Stage){
    if(!data||busy||error||!stage.canRetry)return;
    setBusy(stage.route);setMessage("");
    try{
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"retry",route:stage.route,targetDay:data.targetDay})});
      const body=await res.json();
      setMessage(res.ok&&body.ok?body.message:body.error||"Повтор не поставлен в очередь");
      await refresh();
    }catch{setMessage("Не удалось поставить повтор в очередь");}finally{setBusy(null);}
  }
  const stages=data?.groups.flatMap(g=>g.stages)??[];
  const completed=stages.filter(s=>s.state==="complete").length,failed=stages.filter(s=>s.state==="failed").length;
  return <section className="scheduler-root">
    <div className="scheduler-toolbar"><div><strong>{data?"Данные за "+day(data.targetDay):"Состояние загрузки"}</strong><p>Последняя связь: {time(data?.checkedAt??null)} (Красноярск)</p></div><div className="scheduler-actions"><Link href="/admin/logs">История логов</Link><button type="button" disabled={refreshing} onClick={async()=>{setRefreshing(true);try{await refresh()}finally{setRefreshing(false)}}}>{refreshing?"Обновление…":"Обновить состояние"}</button></div></div>
    {error&&<div className="scheduler-alert" role="alert">{error} Последние полученные данные могут быть устаревшими.</div>}
    {!data&&!error&&<p role="status">Загрузка состояния…</p>}
    {data&&<>
      <div className="scheduler-summary"><div><span>Завершено</span><strong>{completed} / {stages.length}</strong></div><div><span>Ошибки</span><strong>{failed}</strong></div><div><span>Остальные этапы</span><strong>{stages.length-completed-failed}</strong></div><div><span>Связь</span><strong>{data.online&&!error?"Есть":"Нет актуальной связи"}</strong></div></div>
      {data.blocked&&<div className="scheduler-alert" role="alert">Очередь остановлена: предыдущий запрос не подтверждён. Повтор недоступен до сверки.</div>}
      {!data.online&&<div className="scheduler-alert">Нет свежего журнала планировщика. Повтор недоступен.</div>}
      {!data.recoveryOpen&&<div className="scheduler-note">Окно восстановления текущего дня закрыто.</div>}
      {message&&<div className="scheduler-note" role="status">{message}</div>}
      {data.groups.map(group=>{
        const done=group.stages.filter(s=>s.state==="complete").length;
        return <article className="scheduler-group" key={group.id}>
          <div className="scheduler-group-head"><h2>{group.label}</h2><span>{done} из {group.stages.length} завершено</span></div>
          <progress aria-label={"Прогресс "+group.label} value={done} max={group.stages.length}/>
          {group.isolated&&<div className="scheduler-alert">Ozon ожидает сверки предыдущего запроса. Повтор автоматически разрешится при наличии подтверждения; WB и Яндекс не блокируются.</div>}
          <div className="scheduler-table-scroll"><table><thead><tr><th>Этап</th><th>Статус</th><th>Последнее изменение</th><th>Попытки</th><th>Действие</th></tr></thead><tbody>
            {group.stages.map(stage=><tr key={stage.route}><td><strong>{stage.label}</strong>{stage.detail&&<small>{stage.detail}</small>}{stage.retryAt&&Date.parse(stage.retryAt)>Date.now()&&<small>Ожидание лимита до {time(stage.retryAt)}</small>}</td><td><span className={"scheduler-status scheduler-"+stage.state}><i/>{labels[stage.state]??"Нет данных"}</span></td><td>{time(stage.updatedAt)}</td><td>{stage.attempts}</td><td>{stage.canRetry?<button type="button" disabled={!!busy||!!error} onClick={()=>void retry(stage)}>{busy===stage.route?"Запрос…":"Повторить"}</button>:<span className="scheduler-muted">—</span>}</td></tr>)}
          </tbody></table></div>
        </article>;
      })}
    </>}
  </section>;
}
