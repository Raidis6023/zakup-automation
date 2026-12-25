"use client";

import { displayNumber } from "@/lib/number-display";
import { useMemo, useState, useTransition, type FormEvent } from "react";
import Button from "@/app/ui/Button";
import ButtonLink from "@/app/ui/ButtonLink";
import ProductDetailsDialog from "@/app/ui/ProductDetailsDialog";
import { cartonVolume, packagingGaps, type Packaging, type PackagingProduct } from "@/lib/procurement/packaging";
import { packagingHistory, saveProcurementPackaging } from "./actions";

const formatDate = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Krasnoyarsk", dateStyle: "short", timeStyle: "short",
});
const number = (value: number | null, metric: "count" | "dimension" | "cartonVolume" | "weight" = "count") => displayNumber(value, metric);
const fields = [
  ["units_per_carton", "Штук в коробе"],
  ["carton_length_mm", "Длина короба, см"],
  ["carton_width_mm", "Ширина короба, см"],
  ["carton_height_mm", "Высота короба, см"],
  ["carton_weight_kg", "Вес короба, кг"],
  ["transport_carton_volume_m3", "Объём короба, м³"],
] as const satisfies readonly (readonly [keyof Packaging, string])[];
const dimensions = ["carton_length_mm", "carton_width_mm", "carton_height_mm"] as const;
const toMillimetres = (value: string) => Number(value.trim().replace(",", ".")) * 10 || null;

function PackagingEditor({ row, canEdit, close, saved }: {
  row: PackagingProduct;
  canEdit: boolean;
  close: () => void;
  saved: (product: PackagingProduct) => void;
}) {
  const [history,setHistory]=useState<Awaited<ReturnType<typeof packagingHistory>>>();
  const [input, setInput] = useState(() => Object.fromEntries(fields.map(([key]) => {
    const value = row[key];
    return [key, value && value > 0 ? String(key.endsWith("_mm") ? value / 10 : value) : ""];
  })) as Record<keyof Packaging, string>);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [length, width, height] = dimensions.map(field => toMillimetres(input[field]));
  const volume = length && width && height && Math.min(length, width, height) > 0
    ? cartonVolume(length, width, height) : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !canEdit) return;
    const form = new FormData(event.currentTarget);
    setError("");
    startTransition(async () => {
      try {
        const result = await saveProcurementPackaging(row.id, row.procurement_packaging_updated_at, form);
        if (result.product) saved(result.product);
        else setError(result.error || "Не удалось сохранить упаковку.");
      } catch {
        setError("Связь прервалась. Проверьте, сохранилась ли карточка, и повторите попытку.");
      }
    });
  }

  return <ProductDetailsDialog title={row.name || row.offer_id} subtitle={row.master_code + " · " + row.offer_id} onClose={close}>
    <form className="procurement-editor" onSubmit={submit}>
      <div className="procurement-editor-fields">{fields.map(([key, label]) => {
        const automatic = key === "transport_carton_volume_m3" && volume !== null;
        return <label key={key}>{label}
          <input className="input" name={key} inputMode={key === "units_per_carton" ? "numeric" : "decimal"}
            value={automatic ? volume.toFixed(9).replace(/0+$/, "").replace(/\.$/, "") : input[key]}
            maxLength={20} readOnly={automatic || pending || !canEdit}
            onChange={event => setInput(old => ({ ...old, [key]: event.target.value }))} />
          {automatic && <small>Рассчитан по габаритам</small>}
        </label>;
      })}</div>
      <p className="procurement-muted">Источник — каталог товаров. {row.procurement_packaging_updated_at
        ? "Упаковка обновлена " + formatDate.format(new Date(row.procurement_packaging_updated_at)) + "."
        : "Дата изменения упаковки не зафиксирована."}</p>
      {error && <p className="ws-notice ws-notice--warning" role="alert">{error}</p>}
      {canEdit && <Button disabled={pending} type="submit">{pending ? "Сохраняем…" : "Сохранить"}</Button>}
    </form>
    {canEdit&&<details onToggle={e=>{if(e.currentTarget.open&&!history)void packagingHistory(row.id).then(setHistory).catch(()=>setError("История недоступна"))}}>
      <summary>История упаковки</summary>
      {history?.length===0&&"Изменений пока нет"}
      {history?.map(h=><p key={h.id}><strong>{h.author} · {formatDate.format(new Date(h.changed_at))}</strong>
      {fields.map(([k,label])=>{const show=(v:number|null)=>v==null?"—":(k.endsWith("_mm")?v/10:v).toLocaleString("ru",{maximumFractionDigits:9});
      return h.previous[k]!==h.current_values[k]&&<span key={k} style={{display:"block"}}>{label} · {show(h.previous[k])} → {show(h.current_values[k])}</span>})}</p>)}
    </details>}
  </ProductDetailsDialog>;
}

export default function PackagingCatalog({ rows, canEdit, hasUpdateDate, initialMissing, initialEnot }: {
  rows: PackagingProduct[];
  canEdit: boolean;
  hasUpdateDate: boolean;
  initialMissing: boolean;
  initialEnot: string;
}) {
  const [query, setQuery] = useState(initialEnot);
  const [missing, setMissing] = useState(initialMissing);
  const [limit, setLimit] = useState(50);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (!initialEnot) return null;
    const matches = rows.filter(row => row.master_code.toUpperCase() === initialEnot.toUpperCase());
    return matches.length === 1 ? matches[0].id : null;
  });
  const [updated, setUpdated] = useState<Record<string, PackagingProduct>>({});
  const [notice, setNotice] = useState(false);
  const catalog = useMemo(() => rows.map(row => updated[row.id] ?? row), [rows, updated]);
  const term = query.trim().toLocaleLowerCase("ru");
  const [sort,setSort]=useState<{field:keyof PackagingProduct,dir:number}>({field:"master_code",dir:1});
  const heading=(field:keyof PackagingProduct,label:string)=><th aria-sort={sort.field===field?(sort.dir===1?"ascending":"descending"):"none"}><button className="packaging-sort" onClick={()=>setSort({field,dir:sort.field===field?-sort.dir:1})}>{label}{sort.field===field?(sort.dir===1?" ↑":" ↓"):""}</button></th>;
  const visible = catalog.filter(row => (!missing || packagingGaps(row).length > 0) &&
    (!term || [row.master_code, row.offer_id, row.name ?? ""].some(value => value.toLocaleLowerCase("ru").includes(term)))).sort((a,b)=>{
    const x=a[sort.field],y=b[sort.field];
    return sort.dir*(typeof x==="number"&&typeof y==="number"?x-y:String(x??"").localeCompare(String(y??""),"ru",{numeric:true}));
  });
  async function download(){
    try{
      const lib=await import("xlsx");
      const book=lib.utils.book_new();
      const grid=lib.utils.aoa_to_sheet([["ЕНОТ","Артикул","Товар",...fields.map(f=>f[1]),"Что заполнить"],...visible.map(row=>[row.master_code,row.offer_id,row.name,...fields.map(([k])=>k.endsWith("_mm")&&row[k]!=null?row[k]/10:row[k]),packagingGaps(row).join(", ")])]);
      lib.utils.book_append_sheet(book,grid,"Упаковка");lib.writeFile(book,"Справочник закупа.xlsx");
    }catch{setExportError(true)}
  }
  const [exportError,setExportError]=useState(false);
  const selected = catalog.find(row => row.id === selectedId);
  const missingCount = catalog.filter(row => packagingGaps(row).length > 0).length;

  return <section className="section procurement-panel">
    <div className="procurement-toolbar">
      <input className="input workspace-search-field" type="search" aria-label="Поиск по ЕНОТу, артикулу или названию"
        value={query} onChange={event => { setQuery(event.target.value); setLimit(50); }} />
      <div className="procurement-filter" role="group" aria-label="Готовность данных упаковки">
        <Button variant={missing ? "secondary" : "primary"} aria-pressed={!missing}
          onClick={() => { setMissing(false); setLimit(50); }}>Все товары ({catalog.length})</Button>
        <Button variant={missing ? "primary" : "secondary"} aria-pressed={missing}
          onClick={() => { setMissing(true); setLimit(50); }}>Мешает расчёту ({missingCount})</Button>
      </div>
      <Button variant="secondary" onClick={download}>Скачать Excel</Button>{exportError&&<span role="alert">Не удалось скачать справочник</span>}
      {canEdit && <ButtonLink className="procurement-toolbar-end" href="/logistics-import" variant="secondary">Импорт логистики</ButtonLink>}
    </div>
    {canEdit && !hasUpdateDate && <p className="ws-notice ws-notice--warning">Редактирование карточек появится после обновления базы.</p>}
    {notice && <p role="status" className="ws-notice ws-notice--success">Упаковка сохранена. Потребность пересчитывается автоматически. <ButtonLink href="/zakup" variant="secondary">К расчёту</ButtonLink></p>}
    {visible.length ? <>
      <div className="procurement-scroll workspace-scrollport" tabIndex={0} role="region" aria-label="Справочник упаковки">
        <table className="procurement-table procurement-packaging-table">
          <thead><tr>{heading("master_code","ЕНОТ")}{heading("offer_id","Артикул / товар")}{heading("units_per_carton","Шт. в коробе")}<th>Габариты, см</th>
            {heading("transport_carton_volume_m3","Объём, м³")}{heading("carton_weight_kg","Вес, кг")}<th>Что заполнить</th>{canEdit&&<th>Действие</th>}</tr></thead>
          <tbody>{visible.slice(0, limit).map(row => {
            const size = dimensions.map(key => row[key]);
            const gaps = packagingGaps(row);
            return <tr key={row.id}>
              <td>{row.master_code}</td>
              <td><button type="button" style={{background:"none",border:0,color:"inherit",padding:0,textAlign:"left",cursor:"pointer"}} onClick={()=>setSelectedId(row.id)}><strong>{row.name || row.offer_id}</strong></button><small>{row.offer_id}</small></td>
              <td>{number(row.units_per_carton)}</td>
              <td>{size.some(value => value && value > 0) ? size.map(value => number(value && value / 10, "dimension")).join(" × ") : "—"}</td>
              <td>{number(row.transport_carton_volume_m3, "cartonVolume")}</td><td>{number(row.carton_weight_kg, "weight")}</td>
              <td>{gaps.length ? <span className="procurement-gap">{gaps.join(" · ")}</span> : "—"}</td>
              {canEdit&&<td><Button variant="secondary" aria-haspopup="dialog" onClick={() => setSelectedId(row.id)}>
                {canEdit && hasUpdateDate ? "Редактировать" : "Открыть"}
              </Button></td>}
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className="procurement-toolbar procurement-pagination">
        <span>Показано {Math.min(limit, visible.length)} из {visible.length}</span>
        {visible.length > limit && <Button variant="secondary" onClick={() => setLimit(limit + 50)}>Показать ещё 50</Button>}
      </div>
    </> : <p>{query || missing ? "По выбранному фильтру товаров нет." : "В справочнике пока нет товаров собственного импорта."}</p>}
    {selected && <PackagingEditor key={selected.id} row={selected}
      canEdit={canEdit && hasUpdateDate} close={() => setSelectedId(null)} saved={product => {
        setUpdated(current => ({ ...current, [product.id]: product }));
        setSelectedId(null);
        setNotice(true);
      }} />}
  </section>;
}
