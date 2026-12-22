"use client";

import { useEffect, useRef, useMemo } from "react";
import type { Sheet, Layout } from "./workbook-layout";
import s from "./drive.module.css";

function column(index: number): string {
  return (index >= 26 ? column(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));
}

function Photo({ photo, offset }: { photo: Layout["pictures"][number]; offset: number }) {
  const ref = useRef<HTMLImageElement>(null);
  const { blob, left, top, width, height } = photo;
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    const element = ref.current!;
    element.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  // Embedded workbook images stay local and never pass through Next's image proxy.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      alt="Изображение на листе"
      loading="lazy"
      decoding="async"
      className={s.photo}
      style={{ left, top: top - offset, width, height }}
    />
  );
}

function plainLayout(rows: string[][]): Layout {
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const x = [0];
  for (let i = 0; i < width; i++) {
    const length = rows.slice(0, 100).reduce((n, r) => Math.max(n, String(r[i] ?? "").length), 0);
    x.push(x[i] + Math.max(90, Math.min(length * 8 + 20, 400)));
  }
  return {
    x,
    y: Array.from({ length: rows.length + 1 }, (_, i) => i * 28),
    styles: {},
    pictures: [],
    merges: [],
  };
}

// Use a separate drawing plane and div-based grid. Shared PANDA table selectors
// must not recolor cells, override their heights or add padding to the sheet.
export default function SheetPage({ sheet, start, zoom }: { sheet: Sheet; start: number; zoom: number }) {
  const { x, y, pictures, styles, merges } = useMemo(() => sheet.layout ?? plainLayout(sheet.rows), [sheet]);
  const cols = x.length - 1,
    rows = y.length - 1,
    end = Math.min(start + 100, rows);
  const top = y[start];
  const width = Math.max(x[cols], ...pictures.map((p) => p.left + p.width));
  const height = (end === rows ? Math.max(y[end], ...pictures.map((p) => p.top + p.height)) : y[end]) - top;
  const columns = Array.from({ length: cols }, (_, j) => j).filter((j) => x[j + 1] > x[j]);
  const visibleRows = Array.from({ length: end - start }, (_, i) => i + start).filter((i) => y[i + 1] > y[i]);
  const covered = new Set<number>();
  const spans = new Map<number, { w: number; h: number; source: number }>();
  for (const merge of merges) {
    const r = merge.s.r,
      c = merge.s.c,
      lastRow = merge.e.r,
      lastCol = merge.e.c;
    if (r >= end || lastRow < start || lastCol >= cols || lastRow >= rows || c < 0 || r < 0) continue;
    const first = Math.max(start, r);
    spans.set(first * cols + c, { w: x[lastCol + 1] - x[c], h: y[lastRow + 1] - y[first], source: r });
    for (let i = first; i <= Math.min(lastRow, end - 1); i++) {
      for (let j = c; j <= lastCol; j++) if (i !== first || j !== c) covered.add(i * cols + j);
    }
  }
  return (
    <div className={s.sheet} tabIndex={0} aria-label={sheet.name}>
      <div className={s.plane} role="table" aria-label={sheet.name} style={{ width: width + 40, zoom }}>
        <div className={s.letters} role="row">
          <div role="columnheader" className={s.corner} />
          {columns.map((j) => (
            <div role="columnheader" key={j} style={{ width: x[j + 1] - x[j] }}>
              {column(j)}
            </div>
          ))}
        </div>
        <div className={s.surface} style={{ height }}>
          <div className={s.numbers}>
            {visibleRows.map((i) => (
              <div role="rowheader" key={i} style={{ height: y[i + 1] - y[i] }}>
                {i + 1}
              </div>
            ))}
          </div>
          <div className={s.cells} style={{ width, height }}>
            {visibleRows.map((i) => (
              <div role="row" key={i}>
                {columns.map((j) => {
                  const k = i * cols + j;
                  if (covered.has(k)) return null;
                  const span = spans.get(k);
                  const source = span?.source ?? i;
                  return (
                    <div
                      key={j}
                      role="cell"
                      className={s.cell}
                      style={{
                        left: x[j],
                        top: y[i] - top,
                        width: span?.w ?? x[j + 1] - x[j],
                        height: span?.h ?? y[i + 1] - y[i],
                        ...styles[source * cols + j],
                      }}
                    >
                      {sheet.rows[source]?.[j]}
                    </div>
                  );
                })}
              </div>
            ))}
            {pictures.map(
              (p, i) =>
                p.top < top + height && p.top + p.height > top && <Photo key={i} photo={p} offset={top} />,
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
