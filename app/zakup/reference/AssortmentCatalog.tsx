"use client";

import { useState, useTransition } from "react";
import Button from "@/app/ui/Button";
import { setProcurementSource } from "./actions";

const labels = {
  unknown: "Не определён", china: "Китай", russia: "Россия", partner: "Партнёр",
  kit: "Комплект", stopped: "Снят с закупки",
};
type Source = keyof typeof labels;
const sources = Object.keys(labels) as Source[];
type Product = { id: string; article: string | null; title: string | null };
export type AssortmentRow = {
  code: string; source: Source; included: boolean; review_import: boolean; article: string | null;
  options: Product[]; product_id: string | null; version: string | null;
};

export default function AssortmentCatalog({ rows, canEdit }: { rows: AssortmentRow[]; canEdit: boolean }) {
  const [filter, setFilter] = useState<Source | "all">("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const [edit, setEdit] = useState<{ row: AssortmentRow; source: Source; id: string }>();
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const search = query.trim().toLowerCase();
  const matches = rows.filter(r => [r.code, r.article, ...r.options.flatMap(p => [p.article, p.title])]
    .some(text => text?.toLowerCase().includes(search)));
  const visible = matches.filter(r => filter === "all" || r.source === filter);
  const issues = rows.filter(r => r.review_import || (r.source === "china" && !r.included));
  function save() {
    if (!canEdit || !edit || pending) return;
    const { row, source, id } = edit;
    start(async () => {
      try {
        const error = await setProcurementSource(row.code, source, id || null, row.version);
        if (error) return setMessage(error);
        setEdit(undefined);
        setMessage(row.code + " · " + labels[source] + ". Потребность обновится автоматически.");
      } catch {
        setMessage("Связь прервалась. Обновите страницу для проверки результата.");
      }
    });
  }
  return <section className="section procurement-panel">
    <div className="procurement-toolbar">
      <input type="search" className="input workspace-search-field" aria-label="Поиск по ассортименту"
        placeholder="ЕНОТ, артикул или товар" disabled={!!edit} value={query}
        onChange={event => { setQuery(event.target.value); setLimit(50); }}/>
      <div className="procurement-filter" role="group" aria-label="Источник снабжения">
        {(["all", ...sources] as const).map(s =>
          <Button key={s} disabled={!!edit} aria-pressed={filter === s} variant={filter === s ? "primary" : "secondary"}
            onClick={() => { setFilter(s); setLimit(50); }}>
            {s === "all" ? "Все" : labels[s]} ({s === "all" ? matches.length : matches.filter(r => r.source === s).length})
          </Button>)}
      </div>
    </div>
    <p className="procurement-muted">В расчёте участвуют товары с источником «Китай». Новые ЕНОТы ждут проверки во вкладке «Не определён». История закупок сохраняется при смене источника.</p>
    {issues.length > 0 && <details><summary>Нужно проверить привязку к закупке · {issues.length}</summary>
      <p>Пока не участвуют в расчёте — {issues.map(r => r.code).join(", ")}.</p>
    </details>}
    {message && <p role="status">{message}</p>}
    <div className="procurement-scroll workspace-scrollport" role="region" aria-label="Ассортимент закупки" tabIndex={0}>
      <table className="procurement-table procurement-packaging-table">
        <thead><tr><th>ЕНОТ</th><th>Артикул / товар</th><th>Источник снабжения</th>
          <th>В расчёте</th>{canEdit && <th>Действие</th>}</tr></thead>
        <tbody>{visible.slice(0, limit).map(row => {
          const selected = row.options.find(p => p.id === row.product_id) ?? row.options[0];
          const draft = edit?.row.code === row.code ? edit : undefined;
          return <tr key={row.code}>
            <td>{row.code}</td>
            <td>{selected?.title || selected?.article || row.article || "Нет карточки"}
              <small>{row.options.map(p => p.article).filter(Boolean).join(" · ")}</small>
              {!row.options.length && <small>Для закупки нужна активная карточка товара</small>}
              {draft?.source === "china" && row.options.length > 1 &&
                <select className="input" aria-label="Карточка для закупки" disabled={pending} value={draft.id}
                  onChange={event => setEdit({...draft, id: event.target.value})}>
                  <option value="">Выберите артикул</option>
                  {row.options.map(p => <option key={p.id} value={p.id}>{p.article} · {p.title}</option>)}
                </select>}
            </td>
            <td>{draft ? <select className="input" aria-label={"Источник " + row.code} disabled={pending} value={draft.source}
              onChange={event => setEdit({...draft, source: event.target.value as Source})}>
              {sources.map(s => <option key={s} value={s} disabled={s === "china" && !row.options.length}>{labels[s]}</option>)}
            </select> : labels[row.source]}</td>
            <td>{row.included ? "Да" : row.source === "china" ? "Проверьте карточку" : "Нет"}</td>
            {canEdit && <td>{draft ? <div className="procurement-filter">
              <Button disabled={pending || (draft.source === "china" && !draft.id)} onClick={save}>Сохранить</Button>
              <Button variant="secondary" disabled={pending} onClick={() => { setEdit(undefined); setMessage(""); }}>Отмена</Button>
            </div> : <Button variant="secondary" disabled={!!edit} onClick={() => {
              setMessage("");
              setEdit({row, source: row.source, id: row.options.find(p => p.id === row.product_id)?.id ??
                (row.options.length === 1 ? row.options[0].id : "")});
            }}>Изменить</Button>}</td>}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <div className="procurement-toolbar procurement-pagination">
      Показано {Math.min(visible.length, limit)} из {visible.length}
      {visible.length > limit && <Button variant="secondary" onClick={() => setLimit(limit + 50)}>Показать ещё 50</Button>}
    </div>
  </section>;
}
