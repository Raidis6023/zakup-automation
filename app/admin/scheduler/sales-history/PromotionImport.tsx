"use client";
import {useRef,useState} from "react";
import {parsePromotion,type PromotionPeriod} from "@/lib/ozon/promotion-period";

import { importPromotion } from "./promotion-action";

export default function PromotionImport(){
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
     setPreview(data);
   }catch(e){setMessage(e instanceof Error?e.message:"Не удалось прочитать файл");}
   finally{setBusy(false);}
 }
 async function save(){
   if(!preview||busy)return;
   setBusy(true);
   try{
     const result=await importPromotion(preview);
     if(result.ok)setPreview(null);
     setMessage(result.message);
   }catch(e){setMessage(e instanceof Error?e.message:"Ошибка импорта");}
   finally{setBusy(false);}
 }
 return <section className="section" aria-label="Импорт рекламы Ozon">
   <h2 className="section-title">Реклама Ozon</h2>
   <p>Выберите Excel с листом «Реклама СЮДА» или Statistics. Для расчёта в «Руководстве» выберите те же даты, что в файле.</p>
   <input type="file" ref={input} hidden accept=".xlsx" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void read(f);}}/>
   <button className="primary-button" disabled={busy} onClick={()=>input.current?.click()}>Загрузить рекламу Ozon</button>
   {preview&&<div role="group" aria-label="Сверка рекламы">
     <p>{preview.from} — {preview.to} · {preview.rows.length} строк · {preview.rows.reduce((s,r)=>s+r.expense,0).toLocaleString("ru-RU",{style:"currency",currency:"RUB"})}</p>
     <p>Распределить рекламу по SKU за выбранный период. Дневные данные и итог начислений Seller сохранятся.</p>
     <button className="primary-button" disabled={busy} onClick={()=>setPreview(null)}>Отмена</button>{" "}
     <button className="primary-button" disabled={busy} onClick={save}>Применить расходы</button>
   </div>}
   {message&&<p role="status">{message}</p>}
 </section>;
}
