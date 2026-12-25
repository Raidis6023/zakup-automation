"use client";
import {useEffect,useState} from "react";
import {useWork} from "../../WorkAccess";
import {priceInbox,decidePrice,deleteDraft} from "./prices";
import Button from "../../ui/Button";
import {useConfirmAction} from "../../ui/ConfirmAction";
import styles from "./prices.module.css";

const labels:Record<string,string>={draft:"Личный вариант",sent:"У аналитика",accepted:"Принят",returned:"На доработку",declined:"Отклонён"};
const rub=(v:number|null)=>v==null?"—":v.toLocaleString("ru-RU",{maximumFractionDigits:2})+" ₽";
export default function PriceInbox({onChange}:{onChange:()=>void}){
  const analyst=useWork().role==="analyst";
  const [rows,setRows]=useState<Awaited<ReturnType<typeof priceInbox>>>([]);
  const [notes,setNotes]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [revision,setRevision]=useState(0);
  const confirm=useConfirmAction();
  useEffect(()=>{
    let active=true;
    const reload=()=>setRevision(n=>n+1);
    priceInbox().then(list=>{if(active)setRows(list)}).catch(()=>{if(active)setError("Не удалось загрузить варианты цен.")});
    window.addEventListener("unit-price-changed",reload);
    return ()=>{active=false;window.removeEventListener("unit-price-changed",reload)};
  },[revision]);
  async function act(id:string,state:string){
    if(busy)return;
    if(state==="delete"&&!await confirm("Удалить изменение?", "Личный вариант цены будет удалён. Основной расчёт останется прежним."))return;
    if(state==="accepted"&&!await confirm("Принять вариант","Цена и результат заменят основной расчёт по выбранной схеме."))return;
    setBusy(true);
    try{
      const problem=state==="delete"?await deleteDraft(id):await decidePrice(id,state,notes[id]||"");
      setError(problem||"");
      if(!problem){setRevision(n=>n+1);if(state==="accepted")onChange()}
    }catch{setError("Обновите список, чтобы проверить статус отправки.")}
    finally{setBusy(false)}
  }
  return <section className={styles.prices}>
    <details>
      <summary>{analyst?"Предложения к проверке":"Личная песочница"} · {rows.length}</summary>
      {!analyst && <p>Откройте товар из ВЭД, введите цену и нажмите «Сохранить вариант». Основной расчёт изменится только после принятия аналитиком.</p>}
      {!analyst && (rows.length ? <div className={styles.scroll}>
        <table><thead><tr>
          {["Название товара","Маркетплейс","Схема продаж","Изменение цены","Изменение прибыли","Передать аналитику","Удалить"].map(title=><th scope="col" key={title}>{title}</th>)}
        </tr></thead><tbody>
          {rows.map(v=>{
            const [market,scheme]=v.model.split("-");
            const draft=v.state==="draft";
            return <tr key={v.id}>
              <td><strong>{v.productName}</strong><small>{v.article}</small>{v.note&&<small>{v.note}</small>}</td>
              <td>{market==="ozon"?"Ozon":market==="wb"?"Wildberries":market==="ym"?"Яндекс Маркет":market}</td>
              <td>{scheme?.toUpperCase()}</td>
              <td>{rub(v.before)} → {rub(v.after)}</td>
              <td>{rub(v.oldProfit)} → {rub(v.profit)}</td>
              <td>{draft?<Button disabled={busy} onClick={()=>act(v.id,"sent")}>Передать аналитику</Button>:labels[v.state]}</td>
              <td>{draft?<button className={styles.trash} type="button" disabled={busy} aria-label={"Удалить изменение "+v.article} onClick={()=>act(v.id,"delete")}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg>
              </button>:"—"}</td>
            </tr>;
          })}
        </tbody></table>
      </div>:<p>Нет сохранённых вариантов.</p>)}
      {analyst && rows.map(v=><div key={v.id} className={styles.row}>
        <div><strong>{v.article} · {v.model.toUpperCase()}</strong>
          <div>{analyst?v.name:labels[v.state]} {v.note}</div></div>
        <span>Цена {rub(v.before)} → {rub(v.after)}</span>
        <span>Прибыль {rub(v.oldProfit)} → {rub(v.profit)}</span>
        {analyst&&<>
          <input placeholder="Комментарий" maxLength={500} aria-label={"Комментарий к "+v.article}
            value={notes[v.id]||""} onChange={e=>setNotes({...notes,[v.id]:e.target.value})}/>
          <Button disabled={busy} onClick={()=>act(v.id,"accepted")}>Принять</Button>
          <Button disabled={busy} variant="secondary" onClick={()=>act(v.id,"returned")}>На доработку</Button>
          <Button disabled={busy} variant="secondary" onClick={()=>act(v.id,"declined")}>Отклонить</Button>
        </>}
      </div>)}
      <Button variant="secondary" disabled={busy} onClick={()=>{setError("");setRevision(n=>n+1)}}>Обновить список</Button>
    </details>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
