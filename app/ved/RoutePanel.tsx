"use client";
import {useState} from "react";
import Button from "../ui/Button";
import {DateField} from "../ui/WorkspaceDateFields";
import {dayOffset} from "@/lib/procurement/china-plan";
import {deliveryPlan} from "@/lib/procurement/ved-arrival";
import {changeRoute} from "./routeActions";
import styles from "../VedOrderReview.module.css";

type Order=Parameters<typeof deliveryPlan>[0]&{
 id:string;updated_at:string;workflow_status:string;created_at:string;last_sent_to_ved_at:string|null;ved_taken_at:string|null;
 production_handoff_date:string|null;transit_departure_date?:string|null;ved_closed_at?:string|null;created_by_user_id?:string|null;
 ved_responsible_user_id:string|null;ved_route?:Record<string,string>&{factories?:Record<string,string>};
};
type Line={id:string;status:string;our_article_snapshot:string|null;product_name_snapshot:string|null};
export type RouteEntry={action:string;employee:string|null;note:string|null;happened_at:string};
const actions:Record<string,string>={consolidator:"Консолидатор",factory:"Фабрика позиции",negotiated:"Отправлено на согласование",confirmed:"Условия подтверждены",plannedReady:"План готовности",ready:"Готов к отгрузке",freight:"Перевозчик и транспорт",customs:"Прибытие на таможню",released:"Выпуск с таможни",forecast:"Прогноз прибытия на склад",exclude:"Исключить позицию",cancel:"Отменить заказ",copy:"Создать копию",reopen:"Открыть повторно",purge:"Удалить тестовый заказ"};
const statusNames:Record<string,string>={sent_to_ved:"Передан в ВЭД",ved_in_work:"В работе ВЭД",returned_for_edit:"На доработке",production_confirmed:"В производстве",in_transit:"В пути",arrived:"Прибыл",cancelled:"Отменён",exclude:"Исключена позиция",reopen:"Открыт повторно",copy:"Создана копия",cancel:"Причина отмены"};
const date=(day?:string|null)=>day?new Date(day).toLocaleDateString("ru-RU",{timeZone:"Asia/Krasnoyarsk"}):"—";
export function RoutePanel({o,items,actor,canEdit,analyst,senior,history,returned}:{
 o:Order;items:Line[];actor:string;canEdit:boolean;analyst:boolean;senior:boolean;history:RouteEntry[];returned?:string;
}){
 const [action,choose]=useState(""),[day,pick]=useState(""),[error,fail]=useState(""),[busy,setBusy]=useState(false);
 const r:Record<string,string>=o.ved_route??{},s=o.workflow_status,d=deliveryPlan(o),imported=o.created_by_name==="Импорт внешних заказов";
 const responsible=canEdit&&(imported||actor===o.ved_responsible_user_id);
 const lines=items.filter(i=>!["cancelled","rejected"].includes(i.status));
 const factories=o.ved_route?.factories??{};
 const options:string[]=[];
 if(responsible){
   if(s==="ved_in_work"){
     options.push("consolidator","factory");
     if(r.consolidator&&!r.negotiated) options.push("negotiated");
     if(r.negotiated&&!r.confirmed) options.push("confirmed");
     if(r.confirmed) options.push("plannedReady");
     if(lines.length>1)options.push("exclude");
   }
   if(s==="production_confirmed"){
     if(!r.ready)options.push("plannedReady","ready");
     options.push("freight");
   }
   if(s==="in_transit"&&!r.released)options.push(r.customs?"released":"customs");
   if(["ved_in_work","production_confirmed","in_transit"].includes(s))options.push("forecast");
 }
 if((analyst&&actor===o.created_by_user_id&&["sent_to_ved","returned_for_edit"].includes(s))||(canEdit&&s==="ved_in_work")) options.push("cancel");
 if(analyst&&s==="cancelled")options.push("copy");
 if(canEdit&&o.ved_closed_at)options.push("reopen");
 if(senior&&o.order_number?.startsWith("TEST-")&&!o.first_sent_to_ved_at)options.push("purge");
 const steps=[
  ["Черновик",imported?null:o.created_at],["Передан в ВЭД",o.first_sent_to_ved_at],["В работе ВЭД",o.ved_taken_at],
  ["На доработке",returned],["Согласование с поставщиком",r.negotiated],["Заказ подтверждён",r.confirmed],
  ["Производство",o.production_handoff_date],["Готов к отгрузке",r.ready],["В пути",o.transit_departure_date],
  ["Таможенное оформление",r.customs],["Доставка до склада",r.released],["Прибыл",o.actual_arrival_date],["Закрыт",o.ved_closed_at]
 ];
 const active=s==="arrived"?3:s==="in_transit"?2:s==="production_confirmed"?1:s==="cancelled"?-1:0;
 const stage=s==="arrived"?o.ved_closed_at?12:11:s==="in_transit"?r.released?10:r.customs?9:8:s==="production_confirmed"?r.ready?7:6:
 s==="ved_in_work"?r.confirmed?5:r.negotiated?4:2:s==="sent_to_ved"?1:s==="returned_for_edit"?3:s==="draft"?0:-1;
 const dates=["negotiated","confirmed","ready","plannedReady","customs","released","forecast"];
 const reason=["exclude","cancel","reopen"].includes(action);
 const delta=d.plan&&o.ved_forecast_date?dayOffset(d.plan,o.ved_forecast_date):null;
 return <section className={styles.panel} aria-label="Движение заказа">
  <div className={styles.row}>
   <ol className="ved-order-stages">{["Согласование","Производство","В пути","Прибыли"].map((x,i)=><li key={x} aria-current={active===i?"step":undefined}><span>{x}</span></li>)}</ol>
   <strong>{steps[stage]?.[0]??statusNames[s]}</strong>{imported&&<small>Импорт</small>}
  </div>
  {r.cancelReason&&<p>Причина отмены — {r.cancelReason}</p>}
  {s!=="cancelled"&&<div className={styles.row}>
   {d.plan&&<span>По плану {date(d.plan)} / с запасом {date(d.buffered)}</span>}
   {d.label&&<strong>Ожидается {d.label}</strong>}
   {delta!==null&&<span>К плану {delta>0?"+":""}{delta} дн. · сверх запаса {Math.max(0,delta-10)} дн.</span>}
   {r.plannedReady&&<span>План готовности {date(r.plannedReady)}</span>}
   {o.actual_arrival_date&&<strong>Прибыл {date(o.actual_arrival_date)}</strong>}
  </div>}
  {r.consolidator&&<p>Консолидатор — {r.consolidator}</p>}
  {r.carrier&&<p>Перевозчик — {r.carrier} · {r.vehicle}</p>}
  <details><summary>Все этапы и история движения</summary>
   <ol>{steps.map(([name,when],i)=><li key={name}>{name} — {date(when)} {i===stage?"(текущий этап)":""}</li>)}</ol>
   {items.filter(i=>factories[i.id]).map(i=><p key={i.id}>{i.our_article_snapshot||i.product_name_snapshot} — {factories[i.id]}</p>)}
   {history.map((h,i)=><div className={styles.entry} key={i}>{statusNames[h.action]??actions[h.action]??h.action} {h.note} <small>{new Date(h.happened_at).toLocaleString("ru-RU")} · {h.employee}</small></div>)}
  </details>
  {options.length>0&&<div className={styles.row}>{options.map(k=><Button type="button" key={k} disabled={busy} variant="secondary" onClick={()=>{choose(k===action?"":k);pick("");fail("")}}>{actions[k]}</Button>)}</div>}
  {action&&<form key={action} className={styles.form} onSubmit={async e=>{
    e.preventDefault();if(busy)return;
    const values=Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>;
    if(dates.includes(action)){if(!day)return fail("Укажите дату.");values.date=day}
    setBusy(true);fail("");
    try{
     const answer=await changeRoute(o.id,o.updated_at,action,values);
     if(answer.error){fail(answer.error);setBusy(false)}
     else if(answer.href)location.assign(answer.href);else location.reload();
    }catch{fail("Проверьте соединение и обновите заказ.");setBusy(false)}
  }}>
   <strong>{actions[action]}</strong>
   {["factory","exclude"].includes(action)&&<select required name="item" aria-label="Товар">{lines.map(i=><option key={i.id} value={i.id}>{i.our_article_snapshot} · {i.product_name_snapshot}</option>)}</select>}
   {dates.includes(action)&&<DateField required value={day} onChange={e=>pick(e.target.value)} aria-label={actions[action]}/>}
   {["consolidator","factory","freight","purge"].includes(action)&&<input required maxLength={180} name="name" aria-label={actions[action]} placeholder={action==="purge"?"Для окончательного удаления введи "+o.order_number:action==="freight"?"Перевозчик":"Название"}/>}
   {action==="freight"&&<input name="vehicle" placeholder="Номер контейнера или машины" required maxLength={80}/>}
   {(reason||action==="forecast"||action==="plannedReady")&&<textarea required={reason} name="reason" maxLength={1500} placeholder={reason?"Обязательная причина":"Причина изменения срока"}/>}
   <div className={styles.row}><Button type="submit" disabled={busy}>{busy?"Сохранение…":"Подтвердить"}</Button>
   <Button type="button" disabled={busy} variant="secondary" onClick={()=>choose("")}>Закрыть</Button></div>
   {error&&<p role="alert">{error}</p>}
  </form>}
 </section>
}
