"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import Link from "next/link";
import {groups,events,allowed,type Inbox,type Notice} from "@/lib/notifications/model";
import {markets,type Market} from "@/lib/workspace/policy";
import {action,url,remember,updated,announce} from "./notice-client";
import "./notices.css";

export function useInbox(user:string|null,full:boolean){
 const [snapshot,setData]=useState<Inbox>(),[error,setError]=useState(""),[toast,setToast]=useState<Notice>();
 const sequence=useRef(0),last=useRef("");
 const data=snapshot?.user===user?snapshot:undefined;
 const refresh=useCallback(async()=>{
  if(!user)return;
  const number=++sequence.current;
  try{
   const r=await fetch(url+"?since="+encodeURIComponent(last.current)+(full?"&full=1":""),{cache:"no-store"});
   if(!r.ok)throw Error();
   const next:Inbox&{alerts:Notice[]}=await r.json();
   if(number!==sequence.current||next.user!==user)return;
   remember(user,next.prefs);
   if(last.current){
    const fresh=next.alerts;
    const notify=fresh.find(n=>allowed(next.prefs,n.kind,"toast",n.urgent));
    if(notify&&!full&&!document.hidden)setToast(notify);
    for(const n of fresh.slice(0,1))announce(user,n.kind,n.id+":"+n.at,n.title,n.body,n.href,n.urgent);
   }
   last.current=next.at;
   setData(next);setError("");
  }catch{if(number===sequence.current){setError("Уведомления временно недоступны");setData(undefined)}}
 },[user,full]);
 useEffect(()=>{last.current="";setToast(undefined)},[user]);
 useEffect(()=>{
  void refresh();
  const timer=setInterval(refresh,full?15000:45000);
  const channel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel(updated):null;
  if(channel)channel.onmessage=refresh;
  const names=["focus",updated,"workspace-tasks-updated"];
  names.forEach(name=>window.addEventListener(name,refresh));
  return ()=>{++sequence.current;channel?.close();clearInterval(timer);names.forEach(name=>window.removeEventListener(name,refresh))};
 },[refresh,full]);
 useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(undefined),6500);return ()=>clearTimeout(t)},[toast]);
 async function act(op:string,n?:Notice,minutes?:number){
  if(!data)return;
  ++sequence.current;
  setData({...data,count:op==="all"?0:Math.max(0,data.count-(n?.unread?1:0)),items:data.items.map(x=>
    (op==="all"||n?.id===x.id)?{...x,unread:false,archive:op==="archive"||op!=="restore"&&x.archive}:x)});
  try{await action({op,user,id:n?.id,stamp:n?.at??data.at,minutes})}catch{await refresh();setError("Данные изменились или действие недоступно. Проверьте ленту.")}
 }
 return {data,refresh,act,toast,dismiss:()=>setToast(undefined),error};
}
type Center=ReturnType<typeof useInbox>;
export function NoticeToast({inbox,open}:{inbox:Center;open:()=>void}){
 const n=inbox.toast;
 if(!n||!inbox.data)return null;
 return <aside className="notice-toast" role="status"><button onClick={()=>{inbox.dismiss();if(inbox.data?.items.some(x=>x.id===n.id))open();else window.location.assign(n.href)}}><b>{n.title}</b><span>{inbox.data.prefs.preview?n.body:"Открыть уведомления"}</span></button><button aria-label="Скрыть" onClick={inbox.dismiss}>×</button></aside>
}
const date=(value:string)=>new Date(value).toLocaleDateString("sv-SE");
const dayTitle=(v:string)=>{
 const d=new Date();if(date(v)===date(d.toISOString()))return "Сегодня";
 d.setDate(d.getDate()-1);return date(v)===date(d.toISOString())?"Вчера":new Date(v).toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"});
};
const marks={tasks:"✓",system:"⚙",notes:"◷",mentions:"@",sync:"↻",messenger:"…",ved:"↗",finance:"₽",purchase:"▤"};
type RequestItem={id:string;title:string;text:string;createdAt:string};
export function NoticeCenter({inbox,requests,loading,error,close,openRequest}:{inbox:Center;requests:RequestItem[];loading:boolean;error:string|null;close:()=>void;openRequest:(id:string)=>void}){
 const [filter,choose]=useState("all"),[query,search]=useState(""),[market,setMarket]=useState(""),[who,setWho]=useState(""),[start,from]=useState(""),[end,to]=useState(""),[limit,more]=useState(25);
 const {data,act}=inbox;
 const items=[...(data?.items??[])];
 for(const r of requests){
  const n=items.find(n=>n.request===r.id);
  if(n)items[items.indexOf(n)]={...n,body:r.text};
  else items.push({kind:"access",id:"request:"+r.id,person:"",request:r.id,action:true,urgent:false,title:r.title,body:r.text,href:"/admin/users",market:"",at:r.createdAt,unread:true,archive:false,wake:null});
 }
 const visible=items.filter(n=>{
  if(filter==="archive"?!n.archive:filter==="later"?!n.wake:n.archive||n.wake)return false;
  if(filter==="todo"?!n.action:filter==="unread"?!n.unread:filter in groups&&events[n.kind][0]!==filter)return false;
  return (!market||market===n.market)&&(!who||who===n.person)&&(!start||date(n.at)>=start)&&(!end||date(n.at)<=end)&&
   [n.body,n.title,n.person].join(" ").toLowerCase().includes(query.trim().toLowerCase());
 }).sort((a,b)=>Number(b.action)-Number(a.action)||Date.parse(b.at)-Date.parse(a.at));
 const label=(n:Notice)=>n.action?"Требуют действия":dayTitle(n.at);
 return <section className="notices" aria-label="Уведомления">
  <header><button disabled={!data?.count} onClick={()=>void act("all")}>Прочитать все</button><Link href="/settings/notifications" onClick={close}>Настройки</Link></header>
  <div className="notice-search">
   <input type="search" aria-label="Поиск уведомлений" placeholder="Поиск по уведомлениям" value={query} onChange={e=>search(e.target.value)}/>
   <select aria-label="Категория" value={filter} onChange={e=>{choose(e.target.value);more(25)}}>
    {Object.entries({all:"Все",unread:"Непрочитанные",todo:"Требуют действия",...groups,later:"Отложенные",archive:"Архив"}).filter(([id])=>!(id in groups)||data?.kinds.some(k=>events[k][0]===id)).map(([id,name])=><option key={id} value={id}>{name}</option>)}
   </select>
  </div>
  <details><summary>Фильтры{(market||who||start||end)?" · активны":""}</summary>
   <div className="notice-search">
    <select aria-label="Сотрудник" value={who} onChange={e=>setWho(e.target.value)}><option value="">Все сотрудники</option>{[...new Set(items.map(x=>x.person).filter(Boolean))].sort().map(v=><option key={v}>{v}</option>)}</select>
    <select aria-label="Маркетплейс" value={market} onChange={e=>setMarket(e.target.value)}><option value="">Все площадки</option>{Object.entries(markets).map(([m,title])=><option key={m} value={m}>{title}</option>)}</select>
    <label>С <input type="date" value={start} onChange={e=>from(e.target.value)}/></label>
    <label>По <input type="date" value={end} onChange={e=>to(e.target.value)}/></label>
    <button onClick={()=>{setMarket("");setWho("");from("");to("");search("");choose("all")}}>Сбросить</button>
   </div>
  </details>
  {inbox.error&&<button role="alert" onClick={inbox.refresh}>{inbox.error} Повторить</button>}
  {error&&<small role="alert">{error}</small>}
  {!visible.length&&!inbox.error&&<p>{!data||loading?"Загрузка…":filter==="unread"?"Все уведомления прочитаны":"Здесь пока нет уведомлений"}</p>}
  {visible.slice(0,limit).map((n,i)=>{
   const group=events[n.kind][0];
   const open=()=>{if(n.unread&&!n.id.startsWith("request:"))void act("read",n);if(n.request)openRequest(n.request);else close()};
   const body=<><span className="notice-mark" aria-hidden>{n.person?n.person.split(" ").map(x=>x[0]).slice(0,2).join(""):marks[group]}</span>
    <span><small>{n.person||groups[group]}{n.market?" · "+markets[n.market as Market]:""} · {n.action?dayTitle(n.at)+" ":""}{new Date(n.at).toLocaleTimeString("ru",{hour:"2-digit",minute:"2-digit"})}</small>
     <b>{n.title}</b><span>{n.body}</span>{n.wake&&<small>Напомнить {new Date(n.wake).toLocaleString("ru")}</small>}
    </span></>;
   return <div key={n.id}>
    {(!i||label(n)!==label(visible[i-1]))&&<h3>{label(n)}</h3>}
    <article data-kind={n.kind} data-read={!n.unread} data-urgent={n.urgent}>
     {n.request?<button className="notice-main" onClick={open}>{body}</button>:<Link className="notice-main" onClick={open} href={n.href}>{body}</Link>}
     <footer>
      {n.unread&&!n.id.startsWith("request:")&&<button onClick={()=>void act("read",n)}>Прочитать</button>}
      {n.action?(n.request&&<button onClick={open}>Рассмотреть</button>):<>
       {!n.archive&&(n.wake?<button onClick={()=>void act("wake",n)}>Вернуть сейчас</button>:<select aria-label="Отложить" value="" onChange={e=>void act("snooze",n,+e.target.value)}><option value="" disabled>Отложить</option><option value="15">На 15 минут</option><option value="60">На час</option><option value="180">На 3 часа</option><option value="1440">На сутки</option></select>)}
       <button onClick={()=>void act(n.archive?"restore":"archive",n)}>{n.archive?"Вернуть из архива":"В архив"}</button>
      </>}
     </footer>
    </article>
   </div>
  })}
  {visible.length>limit&&<button onClick={()=>more(limit+25)}>Показать ещё · {visible.length-limit}</button>}
 </section>
}
