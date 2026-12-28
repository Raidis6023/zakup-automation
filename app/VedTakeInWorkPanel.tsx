"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "./ui/Button";
import styles from "./VedOrderReview.module.css";

type Item={id:string;our_article_snapshot:string|null;product_name_snapshot:string|null;status:string;moq_review_status:string};
type Decision={id:number;action:"take"|"assign"|"return";actor_name:string;previous_name:string|null;
  next_name:string|null;reason:string|null;created_at:string;positions:{id:string;article:string|null;name:string|null}[]};
export type ReviewData={history?:import("./ved/RoutePanel").RouteEntry[];senior?:boolean;supply?:import("./ved/supply").SupplyState;actor:string;people:{id:string;name:string}[];events:Decision[];error?:string};
type Order={id:string;workflow_status:string;updated_at:string;ved_responsible_user_id:string|null;ved_responsible_name:string|null};

async function submit(id:string,version:string,payload:object) {
  const response=await fetch("/api/ved-orders/"+encodeURIComponent(id)+"/take-in-work",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...payload,version})
  });
  const result=await response.json();
  if(!response.ok || !result.ok)throw Error(result.error||"Не удалось обновить заказ");
}

export function TakeButton({id,version,fromList=false}:{id:string;version:string;fromList?:boolean}) {
  const router=useRouter();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  return <div><Button disabled={busy} data-usage="ved.accept" onClick={async()=>{
    setBusy(true);setError("");
    try {
      await submit(id,version,{action:"take"});
      if(fromList)router.push("/ved/orders/"+id+"?from=ved");
      else window.location.reload();
    }catch(e){setError(e instanceof Error?e.message:"Не удалось принять заказ");setBusy(false)}
  }}>{busy?"Принимаем…":"Взять в работу"}</Button>
    {error&&<p role="alert">{error}</p>}</div>;
}

export default function VedTakeInWorkPanel({order,items,review,canEdit}:{
  order:Order;items:Item[];review:ReviewData;canEdit:boolean
}) {
  const [action,open]=useState<"assign"|"return"|null>(null);
  const [next,setNext]=useState("");
  const [reason,setReason]=useState("");
  const [picked,select]=useState<string[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const {events,people,actor}=review;
  const status=order.workflow_status;
  const pending=canEdit && status==="sent_to_ved";
  const active=canEdit && ["ved_in_work","production_confirmed","in_transit"].includes(status);
  const returned=status==="returned_for_edit" && events[0]?.action==="return"?events[0]:null;
  const eligible=items.filter(i=>i.moq_review_status!=="rejected" && !["cancelled","rejected"].includes(i.status));
  const owner=order.ved_responsible_user_id;
  const choices=people.filter(p=>p.id!==owner || p.name!==order.ved_responsible_name);
  if(!active && !pending && !events.length && !review.error)return null;

  function reset(){
    open(null);select([]);setNext("");setReason("");setError("");
  }
  return <section className={styles.panel} aria-label="Ответственный и доработка">
    {review.error&&<p role="alert">{review.error}</p>}
    {returned&&<div className={styles.note}>
      <strong>Аналитику на доработку · {returned.actor_name}</strong>
      <p>{returned.reason}</p>
      {returned.positions.map(p=>p.article||p.name).join(", ")} · Исправьте отмеченные позиции, подтвердите оба блока и повторно передайте заказ в ВЭД.
    </div>}
    {pending&&<div className={styles.row}><strong>Заказ ожидает принятия ВЭД</strong>
      <TakeButton id={order.id} version={order.updated_at}/></div>}
    {active&&!action&&<div className={styles.row}>
      <Button variant="secondary" onClick={()=>open("assign")}>{owner?"Сменить ответственного":"Назначить ответственного"}</Button>
      {status==="ved_in_work"&&actor===owner&&<Button variant="secondary" onClick={()=>open("return")}>Вернуть позиции аналитику</Button>}
    </div>}
    {active&&action&&<form className={styles.form} onSubmit={async e=>{
      e.preventDefault();if(busy)return;
      setBusy(true);setError("");
      try {
        await submit(order.id,order.updated_at,{action,reason,items:picked,next});
        window.location.reload();
      }catch(ex){setError(ex instanceof Error?ex.message:"Не удалось обновить заказ");setBusy(false)}
    }}>
      {action==="assign"?<label>Ответственный ВЭД
        <select className="input" required disabled={busy} value={next} onChange={e=>setNext(e.target.value)}>
          <option value="">{choices.length?"Выберите менеджера":"Нет других доступных менеджеров"}</option>
          {choices.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>:<>
        <strong>На доработку аналитику · выбрано {picked.length} из {eligible.length}</strong>
        <div className={styles.positions}>{eligible.map(item=><label key={item.id}>
          <input type="checkbox" disabled={busy} checked={picked.includes(item.id)} onChange={e=>{
            select(e.target.checked?[...picked,item.id]:picked.filter(id=>id!==item.id));
          }}/><span>{item.our_article_snapshot} · {item.product_name_snapshot}</span>
        </label>)}</div>
        <small>Весь заказ вернётся в «Закуп». Повторное подтверждение потребуется только у выбранных позиций.</small>
      </>}
      <label>{action==="return"?"Что исправить в выбранных позициях *":"Комментарий к передаче"}
        <textarea className="input" maxLength={1500} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)} required={action==="return"}/>
      </label>
      {error&&<p role="alert">{error}</p>}
      <div className={styles.row}>
        <Button type="submit" disabled={busy||(action==="return"?(!picked.length||!reason.trim()):!next)}>
          {busy?"Сохраняем…":action==="return"?"Вернуть на доработку":"Назначить"}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={reset}>Отмена</Button>
      </div>
    </form>}
    {events.length>0&&<details><summary>История назначений и возвратов · {events.length}</summary>
      {events.map(d=><div key={d.id} className={styles.entry}>
        <small>{new Date(d.created_at).toLocaleString("ru-RU",{timeZone:"Asia/Krasnoyarsk"})} · {d.actor_name}</small>
        <div>{d.action==="return"?"Возвращено аналитику · "+d.positions.map(p=>p.article||p.name).join(", "):
          d.action==="take"?"Принят в работу · "+d.next_name:(d.previous_name||"Без ответственного")+" → "+d.next_name}</div>
        {d.reason&&<p>{d.reason}</p>}
      </div>)}
    </details>}
  </section>;
}
