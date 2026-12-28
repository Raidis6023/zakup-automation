"use client";
import {useEffect,useState} from "react";
import {defaults,events,groups,chat,locked,selected,type Prefs,type Inbox,type Kind,type Channel} from "@/lib/notifications/model";
import {url,remember,ring,action,localPush} from "../../notice-client";
import "../../notices.css";

function Toggle({on,label,disabled=false,set}:{on:boolean;label:string;disabled?:boolean;set:(v:boolean)=>void}){
 return <button type="button" className="notice-switch" role="switch" aria-label={label} aria-checked={on} disabled={disabled}
  title={label} onClick={()=>set(!on)}><span/></button>
}
const choices:Record<Channel,string>={panel:"В панели",toast:"На сайте",desktop:"На ПК",sound:"Звук"};
const channels=Object.keys(choices) as Channel[];
const zones=["Europe/Kaliningrad","Europe/Moscow","Europe/Samara","Asia/Yekaterinburg","Asia/Omsk","Asia/Krasnoyarsk","Asia/Irkutsk","Asia/Yakutsk","Asia/Vladivostok","Asia/Magadan","Asia/Kamchatka"];
export default function NoticeSettings({userId:user}:{userId:string}){
 const [info,load]=useState<Inbox>(),[p,set]=useState<Prefs>(defaults),[msg,status]=useState(""),[busy,wait]=useState(false),[push,toggle]=useState(false),[supported,support]=useState(false),[dirty,edit]=useState(false);
 const change=(x:Partial<Prefs>)=>{set({...p,...x});edit(true);status("")};
 useEffect(()=>{
  let live=true;
  const capable=window.isSecureContext&&"Notification" in window&&"serviceWorker" in navigator&&"PushManager" in window;
  support(capable);
  fetch(url+"?settings=1").then(r=>r.json()).then(async data=>{
   if(!live||data.user!==user)throw Error();
   load(data);set(data.prefs);
   if(capable&&localPush(user)){
    const sw=await navigator.serviceWorker.getRegistration("/");const active=await sw?.pushManager.getSubscription();
    if(live)toggle(!!active&&Notification.permission==="granted");
    if(!active)localStorage.removeItem("panda.push");
   }
  }).catch(()=>{if(live)status("Не удалось загрузить параметры. Обновите страницу.")});
  return ()=>{live=false};
 },[user]);
 async function permission(){
  return "Notification" in window&&(Notification.permission==="granted"||await Notification.requestPermission()==="granted");
 }
 async function save(){
  wait(true);
  try{
   if(p.channels.desktop&&!await permission()){status("Браузер не разрешил уведомления. Проверьте разрешения сайта.");return}
   await action({op:"save",user,prefs:p});remember(user,p);edit(false);status("Настройки сохранены");
  }catch{status("Не удалось сохранить. Проверьте время и повторите попытку.")}
  finally{wait(false)}
 }
 async function device(enable:boolean){
  wait(true);
  try{
   if(enable&&!await permission())throw Error();
   await navigator.serviceWorker.register("/panda-push.js");
   const sw=await navigator.serviceWorker.ready;
   let subscription=await sw.pushManager.getSubscription();
   if(enable){
    if(subscription&&!localPush(user)){await subscription.unsubscribe();subscription=null}
    subscription??=await sw.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:info!.key});
    await action({op:"subscribe",user,device:subscription.toJSON()});
    localStorage.setItem("panda.push",user);
   }else{
    if(subscription){
     await action({op:"unsubscribe",user,device:subscription.toJSON()});
     await subscription.unsubscribe();
    }
    localStorage.removeItem("panda.push");
   }
   toggle(enable);status(enable?"Устройство подключено":"Устройство отключено");
  }catch{status("Не удалось изменить подписку. Проверьте подключение и разрешения сайта.")}
  finally{wait(false)}
 }
 if(!info)return <p role="status">{msg||"Загрузка настроек…"}</p>;
 const until=p.pause==="always"?"До отключения":Date.parse(p.pause)>Date.now()?"До "+new Date(p.pause).toLocaleString("ru"):"";
 const prefs=(key:"preview"|"badges"|"critical"|"scheduled",title:string)=><label>{title}<Toggle on={p[key]} label={title} set={v=>change({[key]:v})}/></label>;
 return <div className="notice-settings">
  <section><h2>Способы получения</h2>
   {channels.slice(1).map(c=><label key={c}>{({toast:"Всплывающие карточки в ПАНДЕ",desktop:"Уведомления рабочего стола",sound:"Звук"} as Partial<Record<Channel,string>>)[c]}
    <Toggle on={p.channels[c]} label={choices[c]} set={v=>change({channels:{...p.channels,[c]:v}})}/></label>)}
   {prefs("badges","Счётчик на колокольчике")}{prefs("preview","Показывать текст во всплывающих уведомлениях")}
   <label>Громкость · {p.volume}%<input type="range" min="0" max="100" value={p.volume} onChange={e=>change({volume:+e.target.value})}/></label>
   <button onClick={()=>{ring(p.volume);if("Notification" in window&&Notification.permission==="granted")try{new Notification("ПАНДА",{body:"Проверка уведомлений",silent:true})}catch{status("Браузер не поддерживает проверку")}}}>Проверить звук и уведомление</button>
  </section>
  <section><h2>На этом устройстве</h2>
   <label>При закрытой вкладке<Toggle label="Web Push" disabled={busy||!supported||!push&&(!info.key||!p.channels.desktop||dirty)} on={push} set={device}/></label>
   <p>{!supported?"В этом браузере или подключении Web Push недоступен.":!info.key?"Сервер Web Push пока не настроен.":!push&&(!p.channels.desktop||dirty)?"Сначала включите уведомления рабочего стола и сохраните настройки.":"Подписка действует только в этом браузере. Доставка зависит от разрешений системы."}</p>
  </section>
  <section><h2>Не беспокоить</h2>
   <label>Пауза<select value={until?p.pause:""} onChange={e=>{
    const v=e.target.value;change({pause:!v||v==="always"?v:new Date(Date.now()+Number(v)*3600000).toISOString()})
   }}><option value="">Выключена</option>{until&&p.pause!=="always"&&<option value={p.pause}>{until}</option>}<option value="1">На час</option><option value="4">На 4 часа</option><option value="24">На сутки</option><option value="always">До отключения</option></select></label>
   {prefs("scheduled","Получать оповещения по расписанию")}
   {p.scheduled&&<>
    <div className="notice-days">{["Пн","Вт","Ср","Чт","Пт","Сб","Вс"].map((name,i)=>{const d=(i+1)%7,active=p.days.includes(d);return <button key={d} aria-pressed={active} onClick={()=>change({days:active?p.days.filter(x=>x!==d):[...p.days,d]})}>{name}</button>})}</div>
    <label>С<input type="time" value={p.start} onChange={e=>change({start:e.target.value})}/>до<input type="time" value={p.end} onChange={e=>change({end:e.target.value})}/></label>
    <label>Часовой пояс<select value={p.zone} onChange={e=>change({zone:e.target.value})}>{[...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone,...zones])].map(z=><option key={z}>{z}</option>)}</select></label>
   </>}
   {prefs("critical","Пропускать критические события во время паузы и вне расписания")}
   <p>Пауза отключает звук и всплывающие карточки. История в панели сохраняется.</p>
  </section>
  <section><h2>События</h2><p>Обязательные события остаются в панели. Обычные сообщения видны в мессенджере. Каналы включаются вверху страницы.</p>
  {Object.entries(groups).map(([id,title])=>{
   const kinds=info.kinds.filter(k=>events[k][0]===id);
   if(!kinds.length)return null;
   const cell=(k:Kind,c:Channel)=><Toggle key={c} label={events[k][1]+" · "+choices[c]} on={selected(p,k,c)} disabled={c==="panel"?(locked(k)||chat(k)):!p.channels[c]} set={v=>change({rules:{...p.rules,[k]:{...p.rules[k],[c]:v}}})}/>;
   return <details key={id}><summary>{title}</summary><div className="notice-grid">
    <div><span>Событие</span>{Object.values(choices).map(c=><small key={c}>{c}</small>)}</div>
    {kinds.map(k=><div key={k}><span>{events[k][1]}</span>{channels.map(c=>cell(k,c))}</div>)}
   </div></details>
  })}
  </section>
  <footer><span role="status">{msg||(dirty?"Есть изменения":"")}</span><button disabled={busy||!dirty||p.scheduled&&(!p.days.length||!p.start||!p.end||p.start===p.end)} onClick={save}>Сохранить</button></footer>
 </div>
}
