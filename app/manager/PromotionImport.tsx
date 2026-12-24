"use client";
import {useRef,useState} from "react";
import {parsePromotion,type PromotionPeriod} from "../../lib/ozon/promotion-period";

export default function PromotionImport({from,to,refresh}:{from:string;to:string;refresh:()=>void}){
 const input=useRef<HTMLInputElement>(null);
 const [preview,setPreview]=useState<PromotionPeriod|null>(null);
 const [message,setMessage]=useState("");
 const [busy,setBusy]=useState(false);
 async function read(file:File){
   setBusy(true);setMessage("");setPreview(null);
   try{
     if(file.size>100*1024*1024)throw Error("Файл больше 100 МБ");
     const XLSX=await import("xlsx");
     const book=XLSX.read(await file.arrayBuffer(),{type:"array",sheets:["Реклама СЮДА","Statistics"],cellFormula:false,cellHTML:false});
     const sheet=book.Sheets["Реклама СЮДА"]??book.Sheets.Statistics;
     if(!sheet)throw Error("Нужен лист «Реклама СЮДА» или Statistics");
     const data=parsePromotion(XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,raw:true,defval:null}));
     if(data.from!==from||data.to!==to)throw Error("Выберите в ПАНДЕ период файла "+data.from+" — "+data.to);
     setPreview(data);
   }catch(e){setMessage(e instanceof Error?e.message:"Не удалось прочитать файл");}
   finally{setBusy(false);}
 }
 async function save(){
   if(!preview||busy)return;
   setBusy(true);
   try{
     const response=await fetch("/api/agents/ozon-finance",{method:"POST",headers:{"Content-Type":"application/json"},
       body:JSON.stringify({action:"importPromotion",statement:preview})});
     const result=await response.json();
     if(!response.ok||!result.ok)throw Error(result.error||"Не удалось сохранить расходы");
     setPreview(null);setMessage("Отчёт принят. Пересчитываем прибыль.");refresh();
   }catch(e){setMessage(e instanceof Error?e.message:"Ошибка импорта");}
   finally{setBusy(false);}
 }
 return <div>
   <input type="file" ref={input} hidden accept=".xlsx" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void read(f);}}/>
   <button className="ozf-btn" disabled={busy} onClick={()=>input.current?.click()}>Загрузить рекламу Ozon</button>
   {preview&&<div role="group" aria-label="Сверка рекламы">
     <p>{from} — {to} · {preview.rows.length} строк · {preview.rows.reduce((s,r)=>s+r.expense,0).toLocaleString("ru-RU",{style:"currency",currency:"RUB"})}</p>
     <p>Распределить рекламу по SKU за выбранный период. Дневные данные и итог начислений Seller сохранятся.</p>
     <button className="ozf-btn" disabled={busy} onClick={()=>setPreview(null)}>Отмена</button>{" "}
     <button className="ozf-btn ozf-primary" disabled={busy} onClick={save}>Применить расходы</button>
   </div>}
   {message&&<p role="status">{message}</p>}
 </div>;
}
