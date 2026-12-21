"use client";
import { useMemo } from "react";
import { ratio, type Product } from "./report";
import type { TableView } from "./report-session";

const fields = [
  ["ЕНОТ", (r: Product) => r.code],
  ["КМ Озона", (r: Product) => r.managers.ozon],
  ["КМ ВБ", (r: Product) => r.managers.wb],
  ["КМ ЯМ", (r: Product) => r.managers.yandex],
  ["Название товара из Озона", (r: Product) => r.name],
  ["Прибыль от продаж", (r: Product) => r.profit],
  ["Выручка", (r: Product) => r.revenue],
  ["Реклама", (r: Product) => r.advertising],
  ["ДРР, %", (r: Product) => ratio(r.advertising, r.revenue)],
  ["Хранение", (r: Product) => r.storage],
  ["Расч. выкупы", (r: Product) => r.buyouts],
  ["ABC Озона", (r: Product) => r.ranks.ozon],
  ["ABC ВБ", (r: Product) => r.ranks.wb],
  ["ABC ЯМ", (r: Product) => r.ranks.yandex],
] as const;
const plain = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const short = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const small = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const percent = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 2 });
const money = [5, 6, 7, 9];

function cell(v: string | number | null | undefined, i: number) {
  if (v == null || v === "") return "—";
  if (i > 10) return <span className={"mgr-rank mgr-" + v}>{v}</span>;
  if (typeof v === "string") return v;
  if (i === 8) return percent.format(v);
  if (!money.includes(i)) return plain.format(v);
  return <span className={i === 5 ? (v < 0 ? "ozf-bad" : "ozf-good") : undefined}
    aria-description={v.toLocaleString("ru-RU") + " ₽"}>
    <span className="mgr-full">{plain.format(v)} ₽</span>
    <span className="mgr-short">{v !== 0 && Math.abs(v) < 1 ? (v > 0 ? "<0,001" : ">−0,001")
      : (Math.abs(v) < 1000 ? small : short).format(v / 1000)}</span>
  </span>;
}

type Props = { rows: Product[]; view: TableView; onChange: (value: TableView) => void };

export default function Products({ rows, view, onChange }: Props) {
  const { abc, query, sort } = view;
  const widths = abc ? [7,7,6,6,14,9,9,8,6,8,7,5,4,4] : [8,8,7,7,20,10,10,8,6,8,8];
  const columns = fields.slice(0, widths.length);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const get = fields[sort.col][1];
    return rows.filter(r => !term || [r.code, r.name, ...r.articles, ...Object.values(r.managers)]
      .join(" ").toLowerCase().includes(term)).sort((a, b) => {
      const x = get(a), y = get(b);
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;
      if (y == null || y === "") return -1;
      return sort.dir * (typeof x === "number" && typeof y === "number" ? x - y :
        String(x).localeCompare(String(y), "ru", { numeric: true }));
    });
  }, [query, rows, sort]);
  return <>
    <div className="ozf-section-tools">
      <input className="workspace-search-field" type="search" value={query} onChange={e => onChange({ ...view, query: e.target.value })}
        placeholder="ЕНОТ, товар или КМ" aria-label="Поиск по товарам" />
      <button className="ozf-btn mgr-end" aria-pressed={abc} onClick={() => {
        onChange({ ...view, abc: !abc, sort: abc && sort.col > 10 ? { col: 5, dir: -1 } : sort });
      }}>ABC-анализ</button>
    </div>
    <div className="mgr-scroll">
      <table aria-label="Результаты по товарам">
        <colgroup>{widths.map((w,i) => <col key={i} style={{ width: w + "%" }}/>)}</colgroup>
        <thead><tr>{columns.map(([name], i) => <th scope="col" key={name}
          aria-sort={sort.col === i ? sort.dir === 1 ? "ascending" : "descending" : "none"}>
          <button onClick={() => onChange({ ...view, sort: { col: i, dir: sort.col === i ? -sort.dir : money.includes(i) || i === 8 || i === 10 ? -1 : 1 } })}>
            {name}{money.includes(i) && <span className="mgr-short">, тыс. ₽</span>}
            {sort.col !== i ? " ↕" : sort.dir === 1 ? " ↑" : " ↓"}
          </button></th>)}</tr></thead>
        <tbody>{filtered.length ? filtered.map(r => <tr key={r.id}>{columns.map(([name, get], i) =>
          <td key={name} aria-description={i === 4 ? r.articles.join(", ") : undefined}>{cell(get(r), i)}</td>)}</tr>)
          : <tr><td colSpan={columns.length}>{query ? "Нет совпадений" : "Нет данных за период"}</td></tr>}</tbody>
      </table>
    </div>
  </>;
}
