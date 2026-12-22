"use client";

import { finance } from "@/lib/workspace/policy";
import {useWork} from "@/app/WorkAccess";
import { displayNumber, exactNumber } from "@/lib/number-display";
import { useConfirmAction } from "@/app/ui/ConfirmAction";
import { DateField } from "@/app/ui/WorkspaceDateFields";
import { FINANCE_TARIFF_EFFECTIVE_FROM } from '@/lib/finance-tariff-date';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "../../ui/Button";

type ArchiveRow = {master_code:string; price_source:string|null; archived_at:string};
type Rate = {
  master_code: string; offer_id: string; name: string | null; manager: string;
  cost: number | null; cost_date: string | null;
  mayak: number | null; mayak_date: string | null;
};
function asNumericCell(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n=Number(String(value).trim().replace(",","."));
  if (!Number.isFinite(n) || n<0) throw new Error("Некорректная цена в файле: " + String(value));
  return n;
}
async function execute(payload: Record<string,unknown>) {
  const response=await fetch("/api/agents/ozon-finance",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(payload),cache:"no-store",
  });
  const result=await response.json();
  if(!response.ok || !result.ok) throw new Error(result.error || "Ошибка сохранения");
  return result;
}
export default function RatesEditorClient() {
 const mayWrite=finance(useWork(),"ozon",true);

  const ask = useConfirmAction();
  const fileInput=useRef<HTMLInputElement>(null);
  const [rates,setRates]=useState<Rate[]>([]);
  const [archive,setArchive]=useState<ArchiveRow[]>([]);
  const [archived,setArchived]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const [query,setQuery]=useState("");
  const [showMissingOnly,setShowMissingOnly]=useState(false);
  const [selected,setSelected]=useState("");
  const [effectiveDate,setEffectiveDate]=useState<string>(FINANCE_TARIFF_EFFECTIVE_FROM);
  const [manager,setManager]=useState("");
  const [cost,setCost]=useState("");
  const [mayak,setMayak]=useState("");
  const getRates=useCallback(async()=>{
    try{
      const r=await fetch("/api/agents/ozon-finance?mode=settings",{cache:"no-store"});
      const json=await r.json();
      if(!r.ok || !json.ok) throw new Error(json.error || "Не удалось получить тарифы");
      setRates(json.rows || []);
      setArchive(json.archive || []);
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setLoaded(true);}
  },[]);
  useEffect(()=>{void getRates();},[getRates]);
  const archiveByCode=useMemo(()=>new Map(archive.map(a=>[a.master_code,a])),[archive]);
  const visible=useMemo(()=>rates.filter(r=>archiveByCode.has(r.master_code)===archived),[rates,archived,archiveByCode]);
  const missing=useMemo(()=>visible.filter(r=>r.cost===null || r.mayak===null),[visible]);
  const filtered=useMemo(()=>visible.filter(r=>(
    (!showMissingOnly || r.cost===null || r.mayak===null) &&
    (r.master_code+" "+r.offer_id+" "+(r.name||"")+" "+r.manager)
      .toLocaleLowerCase("ru").includes(query.toLocaleLowerCase("ru"))
  )),[query,visible,showMissingOnly]);
  const current=visible.find(r=>r.master_code===selected);
  function choose(r:Rate){
    setSelected(r.master_code);
    setManager(r.manager==="Не назначен"?"":r.manager);
    setCost(r.cost===null?"":String(r.cost));
    setMayak(r.mayak===null?"":String(r.mayak));
    setMessage("");
  }
  async function restore(row:Rate){
    if (!mayWrite || busy || !await ask("Восстановить", "Вернуть "+row.master_code+" в рабочий справочник? Ранее активные карточки снова будут участвовать в расчётах.")) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await execute({action:"restoreEnot",master_code:row.master_code});
      setSelected("");
      await getRates();
      setMessage("Восстановлен ЕНОТ "+row.master_code);
    } catch(e){ setError(e instanceof Error?e.message:String(e)); }
    finally{setBusy(false);}
  }
  async function save(){
    if(!current) return;
    if(!effectiveDate){setError("Укажите дату начала действия тарифа");return;}
    setBusy(true);setError("");setMessage("");
    try{
      const payload:Record<string,unknown>={
        action:"saveProduct",master_code:current.master_code,
        manager:manager.trim(),valid_from:effectiveDate,
      };
      if(cost.trim()!=="") payload.cost=asNumericCell(cost);
      if(mayak.trim()!=="") payload.mayak=asNumericCell(mayak);
      await execute(payload);
      setMessage("Сохранено: "+current.master_code+". Тарифы действуют с "+effectiveDate);
      await getRates();
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  async function uploadWorkbook(file:File){
    if(!effectiveDate){setError("Сначала укажите дату начала действия данных");return;}
    if(!await ask("Импортировать",
      "Импорт "+file.name+" заменит тарифы и назначение КМ для совпавших товаров на дату "+effectiveDate+". Продолжить?"
    ))return;
    setBusy(true);setError("");setMessage("");
    try{
      const XLSX=await import("xlsx");
      const book=XLSX.read(await file.arrayBuffer(),{type:"array",cellDates:false});
      if(!book.SheetNames.length)throw new Error("В файле нет листов");
      const arr= XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]],{header:1,defval:null,raw:true});
      const headers=arr[0] || [];
      const expected=["Код товара","КМ","Артикул","Product id","Название","SKU","Категория","Цена закупа","ТК маяк"];
      if(expected.some((x,i)=>String(headers[i]??"").trim().toLocaleLowerCase("ru")!==x.toLocaleLowerCase("ru")))
        throw new Error("Неверные столбцы. Ожидаются A: Код товара, B: КМ, D: Product id, F: SKU, H: Цена закупа, I: ТК маяк.");
      const rows=arr.slice(1).filter(x=>x.some(v=>v!==null&&v!=="")).map(x=>({
        master_code:x[0]==null?"":String(x[0]).trim(),
        manager:x[1]==null?"":String(x[1]).trim(),
        offer_id:x[2]==null?"":String(x[2]).trim(),
        product_id:x[3]==null?"":String(x[3]).trim(),
        sku:x[5]==null?"":String(x[5]).trim(),
        cost:asNumericCell(x[7]),mayak:asNumericCell(x[8]),
      }));
      const result=await execute({action:"importWorkbook",rows,valid_from:effectiveDate});
      setMessage("Импортировано "+result.imported+" товаров: себестоимость "+result.prices+
        ", ТК Маяк "+result.mayak+", КМ "+result.managers+". Строк без ЕНОТ: "+result.skipped_blank_rows+".");
      await getRates();
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  return (
    <section id="ozf-rates" className="ozf-panel ozf-rates">
      <h2>Справочник</h2>
      {!loaded && <p className="ozf-rates-caption" role="status">Загрузка справочника…</p>}
      {loaded && <div className="ozf-rate-controls" role="group" aria-label="Раздел справочника">
        {[false,true].map(isArchive=><button key={String(isArchive)} type="button" disabled={busy}
          className={"ozf-btn"+(archived===isArchive?" ozf-primary":"")} aria-pressed={archived===isArchive}
          onClick={()=>{setArchived(isArchive);setSelected("");setQuery("");setShowMissingOnly(false);setMessage("");}}>
          {isArchive?"Архив · "+archive.length:"В работе · "+(rates.length-archive.length)}
        </button>)}
      </div>}
      {archived && <p className="ozf-rates-caption">Архивные ЕНОТ исключены из новых закупок и поставок. История операций сохранена. Без цены закупа в архиве — {missing.filter(r=>r.cost===null).length}.</p>}
      {loaded && !archived && missing.length>0 && <div className="ozf-notice ozf-rates-missing">
        <strong>Не заполнены данные: {missing.length}</strong>
        <p>Нет цены закупа: {visible.filter(r=>r.cost===null).length}; нет тарифа «ТК Маяк»: {visible.filter(r=>r.mayak===null).length}. Прибыль по этим товарам будет рассчитана после заполнения.</p>
      </div>}
      <div className="ozf-rate-controls">
        <div className="ozf-rate-field">
          <span>Тарифы действуют с</span>
          <DateField value={effectiveDate} onChange={e=>setEffectiveDate(e.target.value)} disabled={busy} aria-label="Дата начала действия тарифов"/>
        </div>
        <div className="ozf-rate-field" data-file-drop-zone="Импорт Excel: цена закупа, ТК Маяк и КМ">
          <span>Импорт Excel</span>
          <input ref={fileInput} type="file" accept=".xlsx,.xls" hidden disabled={!mayWrite || busy} onChange={e=>{
            const file=e.target.files?.[0];
            if(file)void uploadWorkbook(file);
            e.currentTarget.value="";
          }}/>
          <Button variant="secondary" className="ozf-rates-upload" disabled={!mayWrite || busy} onClick={()=>fileInput.current?.click()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/></svg>
            {busy?"Обработка…":"Выбрать файл"}
          </Button>
        </div>
        <label className="ozf-rate-field ozf-rate-search">Найти товар
          <input className="workspace-search-field" aria-label="Найти товар по коду, артикулу, КМ или названию"
            value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
        <label className="ozf-missing-filter">
          <input type="checkbox" checked={showMissingOnly} onChange={e=>setShowMissingOnly(e.target.checked)}/>
          <span>Показывать только незаполненные</span>
        </label>
      </div>
      <p className="ozf-rates-caption">При повторной загрузке Excel на ту же дату тарифы обновятся. Пустая цена закупа не заменяется нулём.</p>
      {error&&<p className="ozf-error" role="alert">{error}</p>}
      {message&&<p className="ozf-progress" role="status">{message}</p>}
      <div className="ozf-table-scroll ozf-rates-scroll" tabIndex={0} role="region" aria-label="Справочник закупочных цен и тарифов">
        <table className="ozf-table"><thead><tr>
          <th>ЕНОТ</th><th>Артикул</th><th>КМ</th><th>Цена закупа, руб</th><th>ТК Маяк, ₽/шт</th><th>{archived?"Источник цены при архивации":"Что не заполнено"}</th>
        </tr></thead><tbody>
          {filtered.map(r=><tr key={r.master_code} className={selected===r.master_code?"ozf-row-active":""} onClick={()=>choose(r)} tabIndex={0} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();choose(r);}}}>
            <td><b>{r.master_code}</b></td><td>{r.offer_id}<small>{r.name||""}</small></td>
            <td>{r.manager}</td><td title={exactNumber(r.cost)}>{displayNumber(r.cost,"purchasePrice")}</td>
            <td title={exactNumber(r.mayak)}>{displayNumber(r.mayak,"unitCost")}</td>
            <td>{archived ? (archiveByCode.get(r.master_code)?.price_source ?? "Нет подтверждения") : r.cost===null || r.mayak===null
              ? <span className="ozf-missing-tag">{[r.cost===null?"Себестоимость":null,r.mayak===null?"ТК Маяк":null].filter(Boolean).join(", ")}</span>
              : "Заполнено"}</td>
          </tr>)}
          {loaded && filtered.length===0 && <tr><td className="ozf-empty" colSpan={6}>Товары не найдены</td></tr>}
        </tbody></table>
      </div>
      {loaded && (query.trim()||showMissingOnly) && <p className="ozf-rates-caption">Найдено товаров: {filtered.length}</p>}
      {current&&<div className="ozf-rate-edit">
        <div><h3>{current.master_code} · {current.offer_id}</h3>
          <p>Изменения применяются ко всем размещениям этого ЕНОТ. Тарифы за другие даты сохраняются.</p>
        </div>
        <div className="ozf-edit">
          {archived && mayWrite && <button className="ozf-btn" disabled={busy} onClick={()=>void restore(current)}>Восстановить из архива</button>}
          <label>Ответственный КМ<input disabled={!mayWrite} value={manager} onChange={e=>setManager(e.target.value)}/></label>
          <label>Цена закупа, руб<input disabled={!mayWrite} inputMode="decimal" value={cost} onChange={e=>setCost(e.target.value)} placeholder="Не задана"/></label>
          <label>ТК Маяк, ₽/шт<input disabled={!mayWrite} inputMode="decimal" value={mayak} onChange={e=>setMayak(e.target.value)} placeholder="Не задан"/></label>
          <button className="ozf-btn ozf-primary" disabled={!mayWrite || busy} onClick={()=>void save()}>
            {busy?"Сохраняем…":"Сохранить изменения"}
          </button>
        </div>
      </div>}
    </section>
  );
}
