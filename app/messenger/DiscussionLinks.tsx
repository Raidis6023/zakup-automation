"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Modal, type Client } from "./Hub";
import s from "./messenger.module.css";

export type Topic = {
  id:string; chat:string; creator:string; source:number; title:string; members:string[];
  count:number; unread:number; updated:string; result:string|null; published:boolean;
  path:string|null; object:string|null;
};
export const topicPath=(t:Topic)=>"/messenger?chat="+t.chat+"&topic="+t.id;

export async function discussion<T>(client:Client,op:string,args:Record<string,unknown>,abort?:AbortSignal):Promise<T>{
  const req=client.rpc("workspace_discussions",{p_op:op,p_args:args});
  const {data,error}=await (abort?req.abortSignal(abort):req);
  if(error)throw error;
  return data as T;
}
// Keep the original discussion keys so links saved before the /ved prefix still match.
const paths = {
  "Артикул":"/sku-list?taskProduct=",
  "Заказ":"/orders/",
  "Поставщик":"/registry?supplier=",
  "Поставка":"/zakup/order/",
  "Задача":"/tasks?task=",
  "Коммерческое предложение":"/registry/calculator?offerId=",
};
export function objectPath(kind:string,value:string){
  const prefix=paths[kind as keyof typeof paths];
  let key=value.trim();
  if(!prefix||!key)return "";
  if(/^(https?:|\/)/i.test(key)){
    try{
      const url=new URL(key,window.location.origin);
      if(url.origin!==window.location.origin)return "";
      if(kind==="Артикул")key=url.searchParams.get("taskProduct")||"";
      else if(kind==="Поставщик")key=url.searchParams.get("supplier")||"";
      else if(kind==="Коммерческое предложение")key=url.searchParams.get("offerId")||"";
      else if(kind==="Задача")key=url.searchParams.get("task")||"";
      else key=url.pathname.match(/^\/(?:ved-orders|ved\/orders|orders|zakup\/order)\/([\w-]+)\/?$/)?.[1]||"";
    }catch{return ""}
  }
  if(!key||(!["Артикул","Поставщик"].includes(kind)&&!/^[-a-z0-9_]+$/i.test(key)))return "";
  return prefix+encodeURIComponent(key);
}

export function ObjectPicker({kind,choose,value,change,label,name}:{
  kind:string;choose:(value:string)=>void;value:string;change:(value:string)=>void;label:string;name:(label:string)=>void;
}) {
  return <>
    <label>Связать с объектом
      <select value={kind} onChange={e=>{choose(e.target.value);change("");name("")}}>
        <option value="">Без привязки</option>
        {Object.keys(paths).map(item=><option key={item}>{item}</option>)}
      </select>
    </label>
    {kind&&<>
      <input aria-label="Ссылка или код" value={value} maxLength={500} onChange={e=>change(e.target.value)}
        placeholder={kind==="Артикул"?"Код артикула":kind==="Поставщик"?"Название из реестра":"Ссылка из ПАНДЫ или ID из неё"}/>
      <input aria-label="Подпись ссылки" placeholder="Подпись ссылки" maxLength={90} value={label} onChange={e=>name(e.target.value)}/>
      {value&&!objectPath(kind,value)&&<small role="alert">Проверьте ссылку на объект ПАНДЫ</small>}
    </>}
  </>;
}

export function DiscussionLinks({path}:{path?:string}) {
  const [items,set]=useState<Topic[]>();
  const [error,fail]=useState(false);
  async function lookup(){
    const current=(path??window.location.pathname).replace(/^\/ved\//,"/");
    fail(false);
    try {
      const client=createClient();
      const id=current.match(/^\/(?:ved-orders|ved\/orders|orders|zakup\/order)\/([\w-]+)$/)?.[1];
      const keys=id?["/orders/"+id,"/zakup/order/"+id]:[current];
      const result=await Promise.all(keys.map(p=>discussion<Topic[]>(client,"linked",{path:p})));
      set(result.flat());
    }catch{fail(true)}
  }
  return <span className={s.messageColors} onClick={e=>e.stopPropagation()}>
    <button type="button" className="crm-launch" onClick={lookup}>Обсуждения</button>
    {(items||error)&&<Modal title="Связанные обсуждения" close={()=>{set(undefined);fail(false)}}>
      {error?<small role="alert">Не удалось загрузить обсуждения</small>:items?.length?
        items.map(t=><a className={s.hit} key={t.id} href={topicPath(t)}>
          <strong>{t.title}</strong><span>{t.result||"Ответов · "+t.count}</span>
        </a>):<small>У вас нет обсуждений по этому объекту.</small>}
    </Modal>}
  </span>;
}
