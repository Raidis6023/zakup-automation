"use client";
import {useEffect,useMemo,useState} from "react";
import {MARKET_NAMES} from "@/lib/unit-economics/model-config";
import {commissionColumns,compareSheet,exportHeader,firstRate,identity,applyEdits,
 type CategoryMarket,type CommissionBook,type RateEdit} from "@/lib/unit-economics/commission-format";

const endpoint="/api/unit-economics?kind=commissions";
const pageSize=100;
const message=(e:unknown)=>e instanceof Error?e.message:"Не удалось прочитать справочник.";
export default function CommissionTable({market,analyst}:{market:CategoryMarket;analyst:boolean}){
 const [book,setBook]=useState<CommissionBook>();
 const [search,setSearch]=useState("");
 const [page,setPage]=useState(0);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const [edits,setEdits]=useState<RateEdit[]>([]);
 const [onlyConflicts,setOnlyConflicts]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();
  fetch(endpoint+"&market="+market,{cache:"no-store",signal:controller.signal})
   .then(async response=>{
    const result=await response.json();
    if(!response.ok)throw Error(result.error);
    setBook(result);
   }).catch(e=>{if(!controller.signal.aborted)setError(message(e))});
  return ()=>controller.abort();
 },[market]);
 const conflicts=useMemo(()=>{
  const seen=new Map<string,string>(),different=new Set<string>();
  for(const row of book?.rows??[]){
   const id=identity(market,row),rates=row.slice(firstRate(market)).join("|");
   if(seen.has(id)&&seen.get(id)!==rates)different.add(id);
   seen.set(id,rates);
  }
  return different;
 },[book,market]);
 const rows=useMemo(()=>{
  const query=search.trim().toLowerCase();
  return (book?.rows??[]).filter(r=>(!onlyConflicts||conflicts.has(identity(market,r)))&&
   (!query||r.some(s=>s.toLowerCase().includes(query))));
 },[market,book,search,conflicts,onlyConflicts]);
 if(!book)return error?<p role="alert" className="unit-warning">{error}</p>:<p className="unit-loading">Загружаю комиссии…</p>;
 const current=book;
 const columns=commissionColumns[market];
 const pages=Math.ceil(rows.length/pageSize);
 async function download(){
  setBusy(true);setError("");
  try{
   const xlsx=await import("xlsx");
   const file=xlsx.utils.book_new();
   const sheet=xlsx.utils.aoa_to_sheet([exportHeader(current),...current.rows.map((row,i)=>[i+1,...row])]);
   sheet["!cols"]=[{wch:34},...columns.map((_,i)=>({wch:i<firstRate(market)?42:22}))];
   sheet["!autofilter"]={ref:sheet["!ref"]!};
   xlsx.utils.book_append_sheet(file,sheet,"Комиссии");
   xlsx.writeFile(file,"ПАНДА-"+market+"-"+current.asOf.slice(0,10)+".xlsx");
  }catch(e){setError(message(e))}finally{setBusy(false)}
 }
 async function preview(file:File){
  setBusy(true);setError("");setNotice("");setEdits([]);
  try{
   if(file.size>15*1024*1024)throw Error("Размер файла превышает 15 МБ.");
   const xlsx=await import("xlsx");
   const csv=/\.csv$/i.test(file.name);
   const wb=xlsx.read(csv?await file.text():await file.arrayBuffer(),{type:csv?"string":"array",raw:true,sheets:0});
   const sheet=wb.Sheets[wb.SheetNames[0]];
   if(!sheet?.["!ref"])throw Error("Лист пуст.");
   const bounds=xlsx.utils.decode_range(sheet["!ref"]);
   if(bounds.s.r||bounds.s.c||bounds.e.r>30000||bounds.e.c!==columns.length)throw Error("Проверьте количество строк и столбцов в шаблоне.");
   const grid=xlsx.utils.sheet_to_json<string[]>(sheet,{header:1,raw:false,defval:"",blankrows:true});
   for(const address of Object.keys(sheet)){
    const cell=sheet[address];
    if(cell.f)throw Error("Замените формулу в "+address+" значением.");
    if(cell.t==="n"&&xlsx.utils.decode_cell(address).c>firstRate(market)){
     if(!cell.w?.includes("%"))throw Error("Укажите процент в ячейке "+address+".");
     const {r,c}=xlsx.utils.decode_cell(address);
     if(!grid[r]||!Number.isFinite(cell.v)||Math.abs(cell.v*1e6-Math.round(cell.v*1e6))>1e-7)throw Error("Проверьте точность процента в "+address+".");
     grid[r][c]=String(Number((cell.v*100).toFixed(4)))+"%";
    }
   }
   const changes=compareSheet(current,grid.filter(row=>row.some(x=>x.trim())));
   setEdits(changes);
   if(!changes.length)setNotice("Ставки совпадают с действующими.");
  }catch(e){setError(message(e))}finally{setBusy(false)}
 }
 async function save(){
  setBusy(true);setError("");
  try{
   const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({market,version:current.version,edits})});
   const result=await response.json();
   if(!response.ok)throw Error(result.error);
   setBook({...current,...result,rows:applyEdits(current,edits)});
   setNotice("Справочник обновлён. Сохранённые расчёты не изменились.");
   setEdits([]);setOnlyConflicts(false);setPage(0);
  }catch(e){setError(message(e))}finally{setBusy(false)}
 }
 return <>
  <div className="unit-table-toolbar">
   <div className="unit-table-title">Комиссии по категориям <span>{rows.length.toLocaleString("ru-RU")} из {current.rows.length.toLocaleString("ru-RU")} · обновлено {current.asOf.slice(0,10).split("-").reverse().join(".")}</span></div>
   <div className="unit-toolbar-right">
    {!!conflicts.size&&<button className="unit-button" aria-pressed={onlyConflicts} onClick={()=>{setOnlyConflicts(!onlyConflicts);setPage(0);setSearch("")}}>{onlyConflicts?"Все категории":"Разные ставки · "+conflicts.size}</button>}
    <input className="workspace-search-field" aria-label="Поиск по тарифам" placeholder="Поиск по всем строкам" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/>
   </div>
  </div>
  <div className="unit-table-scroller" key={page+"-"+search+"-"+onlyConflicts}>
   <table className="unit-data-table"><thead><tr>{columns.map(col=><th key={col}>{col}</th>)}</tr></thead>
    <tbody>{rows.slice(page*pageSize,(page+1)*pageSize).map((row,i)=><tr key={i}>
     {row.map((cell,j)=><td key={j} title={cell}>{cell}{!j&&conflicts.has(identity(market,row))&&<strong> · Сверить ставку</strong>}</td>)}
    </tr>)}
    {!rows.length&&<tr><td colSpan={columns.length}>Ничего не найдено</td></tr>}</tbody>
   </table>
  </div>
  <div className="unit-table-toolbar">
   <button className="unit-button" onClick={download} disabled={busy}>Скачать справочник Excel</button>
   {pages>1&&<div className="unit-toolbar-right">
    <button className="unit-button" disabled={!page} onClick={()=>setPage(page-1)}>Назад</button>
    <span>{page+1} из {pages}</span>
    <button className="unit-button" disabled={page+1>=pages} onClick={()=>setPage(page+1)}>Далее</button>
   </div>}
  </div>
  {analyst&&<div className="unit-import-section">
   <h2>Обновление комиссий {MARKET_NAMES[market]}</h2>
   <p>Скачайте справочник, измените ставки в процентах и загрузите файл целиком. Для новой категории добавьте строку без номера. В существующих карточках останутся прежние ставки до повторного выбора категории.</p>
   <label className="unit-upload">Загрузить Excel или CSV<input type="file" disabled={busy} accept=".xlsx,.xls,.csv" onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void preview(file)}}/></label>
   {!!edits.length&&<div>
    <p>Изменено строк — {edits.filter(e=>e.index<current.rows.length).length}. Добавлено — {edits.filter(e=>e.index>=current.rows.length).length}.</p>
    <details><summary>Проверить изменения</summary><div style={{maxHeight:150,overflow:"auto"}}>
     {edits.map(({index,values})=><p key={index}>{current.rows[index]?.slice(0,firstRate(market)).join(" · ")??"Новая категория"} — {current.rows[index]?.slice(firstRate(market)).join(" / ")} → {values.join(" / ")}</p>)}
    </div></details>
    <button className="unit-button" disabled={busy} onClick={save}>Подтвердить обновление</button>
    <button className="unit-button" disabled={busy} onClick={()=>setEdits([])}>Отмена</button>
   </div>}
  </div>}
  {busy&&<p role="status">Обработка файла…</p>}
  {error&&<p role="alert" className="unit-warning">{error}</p>}
  {notice&&<p role="status">{notice}</p>}
 </>;
}
