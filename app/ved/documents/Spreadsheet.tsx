"use client";
import { useEffect, useMemo, useState, useRef } from "react";
import { useSandbox } from "../../sandbox/session";
import SheetPage, { column, Photo } from "./SheetPage";
import type { Sheet } from "./workbook-layout";
import s from "./drive.module.css";
export type Point = [number, number];
const address = ([r, c]: Point) => column(c) + (r + 1);
const fmt = (n: number) => n.toLocaleString("ru", { maximumFractionDigits: 8 });
function Catalog({ sheet }: { sheet: Sheet }) {
  const [q, query] = useState(""),
    [photos, filter] = useState(false);
  const first = sheet.rows.findIndex((row) => row.some((v) => /артикул|sku|article|货号/i.test(v)));
  const header = sheet.rows[Math.max(0, first)] ?? [];
  const sku = header.findIndex((v) => /артикул|sku|article|货号/i.test(v));
  const layout = sheet.layout;
  const rows = useMemo(() => {
    const pictures = new Map<number, NonNullable<Sheet["layout"]>["pictures"]>();
    for (const p of layout?.pictures ?? []) {
      const index = layout!.y.findIndex((v) => v > p.top + p.height / 2) - 1;
      pictures.set(index, [...(pictures.get(index) ?? []), p]);
    }
    return Array.from({ length: Math.max(sheet.rows.length, (layout?.y.length ?? 1) - 1) }, (_, i) => ({
      i,
      row: sheet.rows[i] ?? [],
      images: pictures.get(i) ?? [],
    })).filter(({ i, row, images }) => i > first && (images.length || row.some(Boolean)));
  }, [sheet, layout, first]);
  const found = rows.filter(
    (v) => (!photos || v.images.length) && v.row.join(" ").toLowerCase().includes(q.toLowerCase()),
  );
  const [limit, more] = useState(48);
  return (
    <div className={s.sheet} style={{ padding: 12 }}>
      <input
        className="input"
        type="search"
        placeholder="Поиск по каталогу"
        value={q}
        onChange={(e) => query(e.target.value)}
      />
      <label>
        <input type="checkbox" checked={photos} onChange={(e) => filter(e.target.checked)} /> Только с фото ·{" "}
        {found.length}
      </label>
      <div className={s.gallery}>
        {found.slice(0, limit).map(({ i, row, images }) => (
          <article key={i}>
            {images.map((photo, j) => (
              <Photo key={j} photo={photo} offset={0} card />
            ))}
            <strong>{row[sku] || "Строка " + (i + 1)}</strong>
            {row.map((v, j) =>
              v && j !== sku ? (
                <div key={j}>
                  {header[j] || column(j)} · {v}
                </div>
              ) : null,
            )}
          </article>
        ))}
      </div>
      {found.length > limit && <button onClick={() => more(limit + 48)}>Показать ещё</button>}
    </div>
  );
}
export default function Spreadsheet({ sheets, zoom, fileId }: { sheets: Sheet[]; zoom: number; fileId: string }) {
  const sandbox = useSandbox(),
    memory = "panda.sheet." + fileId;
  const [tab, select] = useState(() => {
    try {
      if (sandbox) return 0;
      return Math.max(
        0,
        sheets.findIndex((sh) => sh.name === localStorage.getItem(memory)),
      );
    } catch {
      return 0;
    }
  });
  const [start, offset] = useState(0),
    [a, anchor] = useState<Point>([0, 0]),
    [b, end] = useState<Point>([0, 0]);
  const [freeze, pin] = useState<Point>([0, 0]),
    [catalog, mode] = useState(false);
  const [q, query] = useState(""),
    [hint, message] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const sheet = sheets[tab],
    total = sheet.layout ? sheet.layout.y.length - 1 : sheet.rows.length;
  function go(i: number, r = 0, c = 0) {
    if (i !== tab) pin([0, 0]);
    select(i);
    offset(Math.floor(r / 100) * 100);
    anchor([r, c]);
    end([r, c]);
    try {
      if (!sandbox) localStorage.setItem(memory, sheets[i].name);
    } catch {}
  }
  const hits = useMemo(() => {
    const out: [number, number, number][] = [];
    const term = q.trim().toLowerCase();
    if (term)
      sheets.forEach((sh, i) =>
        sh.rows.forEach((row, r) =>
          row.forEach((v, c) => {
            if (String(v).toLowerCase().includes(term)) out.push([i, r, c]);
          }),
        ),
      );
    return out;
  }, [q, sheets]);
  function find() {
    const index = hits.findIndex(([i, r, c]) => i === tab && r === a[0] && c === a[1]);
    if (hits.length) go(...hits[(index + 1) % hits.length]);
  }
  const range = useMemo(() => {
    let sum = 0,
      n = 0,
      count = 0;
    const lines: string[] = [];
    for (let r = Math.min(a[0], b[0]); r <= Math.max(a[0], b[0]); r++) {
      const line: string[] = [];
      for (let c = Math.min(a[1], b[1]); c <= Math.max(a[1], b[1]); c++) {
        const v = String(sheet.rows[r]?.[c] ?? "");
        if (v) count++;
        const num = sheet.numeric?.[address([r, c])];
        if (num !== undefined) {
          sum += num;
          n++;
        }
        line.push(v.replace(/[\t\r\n]/g, " "));
      }
      lines.push(line.join("\t"));
    }
    return { text: lines.join("\n"), sum, n, count };
  }, [a, b, sheet]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || catalog) return;
      if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        search.current?.select();
      }
    }
    function copy(e: ClipboardEvent) {
      if (catalog || e.target instanceof HTMLInputElement || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", range.text);
      message("Скопировано");
    }
    document.addEventListener("keydown", key);
    document.addEventListener("copy", copy);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("copy", copy);
    };
  }, [range, catalog]);
  return (
    <div className={s.book}>
      <div className={s.formula}>
        {sandbox && <button onClick={() => mode(!catalog)}>{catalog ? "Таблица" : "Каталог"}</button>}
        {!catalog && (
          <>
            <b>
              {address(a)}
              {address(a) !== address(b) && " : " + address(b)}
            </b>
            <i>fx</i>
            <input
              aria-label="Значение или формула"
              readOnly
              value={sheet.formulas?.[address(a)] ?? sheet.rows[a[0]]?.[a[1]] ?? ""}
            />
            <button
              aria-pressed={freeze[0] > 0}
              onClick={() => pin([freeze[0] ? 0 : Math.max(1, a[0]), freeze[1]])}
              title="Закрепить строки выше выбранной"
            >
              Строки {freeze[0] || ""}
            </button>
            <button
              aria-pressed={freeze[1] > 0}
              onClick={() => pin([freeze[0], freeze[1] ? 0 : Math.max(1, a[1])])}
              title="Закрепить столбцы левее выбранного"
            >
              Столбцы {freeze[1] || ""}
            </button>
            <input
              ref={search}
              type="search"
              placeholder="Поиск по книге"
              value={q}
              onChange={(e) => query(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") find();
              }}
            />
            {q && (
              <button disabled={!hits.length} onClick={find}>
                Найти · {hits.length}
              </button>
            )}
            {total > 100 && (
              <>
                <button disabled={!start} onClick={() => go(tab, start - 100)}>
                  ‹
                </button>
                {start + 1}–{Math.min(total, start + 100)} / {total}
                <button disabled={start + 100 >= total} onClick={() => go(tab, start + 100)}>
                  ›
                </button>
              </>
            )}
          </>
        )}
      </div>
      {sheet.simplified && <small>Упрощённый просмотр · для исходного оформления скачайте файл</small>}
      {sandbox && catalog ? (
        <Catalog key={tab} sheet={sheet} />
      ) : (
        <SheetPage
          key={tab + "-" + start}
          sheet={sheet}
          start={start}
          zoom={zoom}
          a={a}
          b={b}
          freeze={freeze}
          choose={(p, extend) => {
            message("");
            if (!extend) anchor(p);
            end(p);
          }}
        />
      )}
      <div className={s.tabs}>
        {sheets.map((v, i) => (
          <button key={v.name} aria-pressed={tab === i} onClick={() => go(i)}>
            {v.name}
          </button>
        ))}
        <small style={{ marginLeft: "auto" }}>
          {hint}　{range.n > 0 && "Среднее " + fmt(range.sum / range.n) + "　Сумма " + fmt(range.sum)}　Количество{" "}
          {range.count}
        </small>
      </div>
    </div>
  );
}
