"use client";

import { useEffect, useRef, useState } from "react";
import { scopes } from "@/lib/usage/reset";
import { shift } from "@/lib/usage/report";
import { DateField } from "../../ui/WorkspaceDateFields";

const periods=[["24h","24 часа"],["7d","7 дней"],["28d","4 недели"],["custom","Свои даты"]];
const groups=[...new Set(scopes.map(s=>s.group))];
const date=(value:string)=>value.split("-").reverse().join(".");

export default function UsageReset({today,close,done}:{
  today:string;close:()=>void;done:(count:number)=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [period,setPeriod]=useState("24h");
  const [from,setFrom]=useState(today);
  const [to,setTo]=useState(today);
  const [scope,setScope]=useState("");
  const [query,setQuery]=useState("");
  const [confirm,setConfirm]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const selected=scopes.find(s=>s.key===scope);
  const custom=period==="custom";
  const min=shift(today,-390);
  const valid=selected&&(!custom||from>=min&&to>=from&&to<=today);
  const label=custom?date(from)+(from!==to?" — "+date(to):""):"Последние "+periods.find(p=>p[0]===period)![1];
  async function remove(){
    if(!valid||busy||!confirm)return;
    setBusy(true);
    setError("");
    try{
      const res=await fetch("/api/admin/usage",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({command:"reset",confirmed:true,period,scope,from,to})});
      const result=await res.json();
      if(!res.ok||result.ok!==true)throw Error(result.error||"Сброс не выполнен");
      done(result.removed);
    }catch(e){setError(e instanceof Error?e.message:"Проверьте соединение и обновите отчёт.");setBusy(false);}
  }
  const options=scopes.filter(s=>(s.group+" "+s.label).toLowerCase().includes(query.toLowerCase().trim()));
  return <dialog className="usage-reset usage-panel" ref={dialog} aria-labelledby="usage-reset-heading"
      onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <h2 id="usage-reset-heading">{confirm?"Удалить выбранную статистику?":"Сброс статистики"}</h2>
    {!confirm?<><h3>За какой период</h3>
      <div className="usage-toolbar">{periods.map(([key,name])=>
        <button key={key} aria-pressed={period===key} onClick={()=>setPeriod(key)}>{name}</button>)}</div>
      {custom&&<div className="usage-toolbar">
        <span>С</span><DateField aria-label="Сброс с даты" min={min} max={today} value={from} onChange={e=>{
          setFrom(e.target.value);if(from===to||e.target.value>to)setTo(e.target.value);
        }}/>
        <span>По</span><DateField aria-label="Сброс по дату" min={from||min} max={today} value={to} onChange={e=>setTo(e.target.value)}/>
      </div>}
      {custom&&<p>Одинаковые даты выберут один день. Обе даты включены, время красноярское.</p>}
      <h3>Что очистить</h3>
      <div className="usage-toolbar"><input type="search" className="workspace-search-field"
        aria-label="Поиск области сброса" placeholder="Раздел, подраздел или функция" value={query}
        onChange={e=>{setQuery(e.target.value);setScope("");}}/></div>
      <div className="usage-choices" role="group" aria-label="Область сброса">
        {groups.map(group=>{
          const items=options.filter(o=>o.group===group);
          return items.length?<div key={group}>
            {group!=="Весь сайт"&&<small>{group}</small>}
            {items.map(o=><button key={o.key} aria-pressed={scope===o.key} onClick={()=>setScope(o.key)}>
              {o.label}{scope===o.key&&<span aria-hidden="true">✓</span>}
            </button>)}</div>:null;
        })}
        {!options.length&&<p>Ничего не найдено</p>}
      </div>
    </>:<p>Все сотрудники · Все роли. Отменить удаление нельзя. Заказы, задачи, переписка и личные настройки сохранятся.</p>}
    <div className="usage-reset-summary"><b>{selected?.label??"Выберите область сброса"}</b><span>{label}</span></div>
    {error&&<p role="alert" className="usage-error">{error}</p>}
    <div className="usage-toolbar">
      <button disabled={busy} onClick={close}>Отмена</button>
      {confirm?<><button className="usage-right" disabled={busy} onClick={()=>{setConfirm(false);setError("");}}>Назад</button>
        <button className="usage-delete" disabled={busy} onClick={remove}>{busy?"Удаляем…":"Удалить статистику"}</button></>:
        <button className="usage-right" disabled={!valid} onClick={()=>setConfirm(true)}>Продолжить</button>}
    </div>
  </dialog>;
}
