"use client";
import { useState } from "react";
import Button from "../ui/Button";
import styles from "../VedOrderReview.module.css";
import { supplyAction, type SupplyState, type Reserve } from "./supply";
type Position={id:string;order_quantity:number;our_article_snapshot:string|null;moq_quantity:number|null;
  unit_price_cny:number|null;units_per_carton_snapshot:number|null;status:string;moq_review_status:string};
function useChange(){
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  async function send(input:Parameters<typeof supplyAction>[0]){
    if(busy)return;
    setBusy(true);setError("");
    try{
      const problem=await supplyAction(input);
      if(!problem){window.location.reload();return;}
      setError(problem);
    }catch{setError("Проверь подключение и обнови заказ.")}
    setBusy(false);
  }
  return {send,busy,error};
}
const titles:Record<string,string>={terms:"Условия заказа",hold:"Оставлено у поставщика",dispatch:"Добавлено в отправку",close:"Заказ закрыт"};
export function SupplyPanel({state,order,status,items,canEdit,owner}:{
  state:SupplyState;order:string;status:string;items:Position[];canEdit:boolean;owner:boolean
}){
  const {busy,send,error}=useChange();
  const options=items.filter(i=>i.status!=="cancelled"&&i.status!=="rejected"&&i.moq_review_status!=="rejected");
  const [chosen,setChosen]=useState("");
  const item=options.find(i=>i.id===chosen)??options[0];
  const edit=canEdit&&owner&&status==="ved_in_work";
  const hold=canEdit&&status==="production_confirmed";
  const retained=state.held.find(r=>r.item_id===item?.id);
  if(!edit&&!hold&&status!=="arrived"&&!state.events.length&&!options.some(i=>state.initial[i.id]!=null))return null;
  return <section className={styles.panel}>
    {status==="arrived"&&<div className={styles.row}>
      <strong>{state.closed?"Заказ закрыт":"Заказ прибыл"}</strong>
      {state.pending&&<span>Прибыло, ожидается обновление 1С</span>}
      {!state.closed&&canEdit&&<Button disabled={busy} onClick={()=>{
        if(confirm("Закрыть прибывший заказ? Остатки обновятся только из 1С."))void send({action:"close",order});
      }}>Закрыть заказ</Button>}
    </div>}
    {(edit||hold)&&item&&<details className={styles.form}>
      <summary>{edit?"Количество к производству и MOQ":"Оставить у поставщика"}</summary>
      <select aria-label="Позиция заказа" value={item.id} onChange={e=>setChosen(e.target.value)}>
        {options.map(i=><option key={i.id} value={i.id}>{i.our_article_snapshot} · {i.order_quantity} шт.</option>)}
      </select>
      {hold&&retained?<p>В отправке {item.order_quantity-retained.held} шт. · У поставщика {retained.held} шт.</p>:
      <form key={item.id} onSubmit={e=>{
        e.preventDefault();
        const fields=new FormData(e.currentTarget);
        const units=Number(fields.get("qty")),moq=Number(fields.get("moq")),note=String(fields.get("note")??"").trim();
        if(!confirm(hold?"Оставить "+units+" шт. у поставщика? В отправке останется "+(item.order_quantity-units)+" шт.":"Сохранить итоговое количество "+units+" шт. и MOQ "+moq+"?"))return;
        void send({action:edit?"terms":"hold",order,item:item.id,units,moq:edit?moq:undefined,note,
          expected:{qty:item.order_quantity,price:item.unit_price_cny,moq:item.moq_quantity}});
      }}>
        <div className={styles.row}>
          {edit&&<label>MOQ <input name="moq" type="number" min="1" defaultValue={item.moq_quantity??""} required/></label>}
          <label>{edit?"К производству":"Оставить, шт."} <input name="qty" type="number" min={edit?item.units_per_carton_snapshot||1:1}
            step={edit?item.units_per_carton_snapshot||1:1} max={hold?item.order_quantity:undefined} defaultValue={edit?item.order_quantity:""} required/></label>
        </div>
        <label>{edit?"Комментарий · ниже MOQ укажи договорённость с поставщиком":"Поставщик и место хранения"}
          <textarea name="note" maxLength={1000} required={hold}/></label>
        <Button type="submit" disabled={busy}>{edit?"Сохранить условия":"Оставить у поставщика"}</Button>
      </form>}
    </details>}
    {options.length>0&&<details><summary>Количество по позициям</summary>
      {options.map(i=><p key={i.id}>{i.our_article_snapshot} · Аналитик {state.initial[i.id]??"—"} · MOQ {i.moq_quantity??"—"} · К производству {i.order_quantity}
        {state.held.some(r=>r.item_id===i.id)&&" · В исходной отправке "+(i.order_quantity-state.held.find(r=>r.item_id===i.id)!.held)}</p>)}
    </details>}
    {state.events.length>0&&<details><summary>История условий и отгрузок · {state.events.length}</summary>
      {state.events.map(e=><div key={e.id} className={styles.entry}>
        <strong>{e.article&&e.article+" · "}{titles[e.kind]} {e.kind==="dispatch"&&(e.target_id===order?"из другого заказа":"в другой заказ")}</strong>
        {e.previous&&e.current_values?<p>Цена, ¥ {e.previous.price} → {e.current_values.price} · MOQ {e.previous.moq} → {e.current_values.moq} · Количество {e.previous.qty} → {e.current_values.qty}</p>:e.units&&<p>{e.units} шт.</p>}
        <small>{new Date(e.happened_at).toLocaleString("ru-RU")} · {e.employee} {e.note&&" · "+e.note}</small>
      </div>)}
    </details>}
    {error&&<p role="alert">{error}</p>}
  </section>
}

export function Reserves({rows,targets,canEdit}:{rows:Reserve[]|null;targets:{id:string;number:string}[];canEdit:boolean}){
  const {busy,send,error}=useChange();
  return <section className={styles.panel}><strong>Позиций · {rows?.length??"—"}</strong>
    {!rows?<p>Не удалось загрузить остатки.</p>:!rows.length?<p>Нет отложенных товаров.</p>:rows.map(r=>
      <form className={styles.entry} key={r.item_id} onSubmit={e=>{
        e.preventDefault();
        const fields=new FormData(e.currentTarget);
        const units=Number(fields.get("qty")),target=String(fields.get("order"));
        if(confirm("Включить "+units+" шт. в отправку "+targets.find(t=>t.id===target)?.number+"?"))
          void send({action:"dispatch",order:r.order_id,item:r.item_id,units,target});
      }}>
        <p><strong>{r.article} · {r.remaining} шт.</strong> · {r.title} · {r.supplier} · {r.order_number}</p>
        {canEdit&&(!targets.length||targets.some(t=>t.id===r.order_id))&&<small>Ожидается отправка исходного заказа или следующая партия в производстве.</small>}
        {canEdit&&!targets.some(t=>t.id===r.order_id)&&targets.length>0&&<div className={styles.row}>
          <select aria-label="Заказ для отправки" name="order" required defaultValue=""><option value="">Выбери отправку</option>
            {targets.map(t=><option key={t.id} value={t.id}>{t.number}</option>)}</select>
          <input type="number" aria-label="Количество" required min={1} max={r.remaining} name="qty" defaultValue={r.remaining}/>
          <Button type="submit" disabled={busy}>Включить в отправку</Button>
        </div>}
      </form>)}
    {error&&<p role="alert">{error}</p>}
  </section>
}
