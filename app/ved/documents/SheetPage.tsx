"use client";

import {ColumnMenu} from "../../ui/TableColumns";
import type {Point} from "./Spreadsheet";
import { useState,useEffect, useRef, useMemo } from "react";
import type { Sheet, Layout } from "./workbook-layout";
import s from "./drive.module.css";

export function column(index: number): string {
  return (index >= 26 ? column(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));
}

export function Photo({ photo, offset,card }: {card?:boolean; photo: Layout["pictures"][number]; offset: number }) {
  const modal=useRef<HTMLDialogElement>(null);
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
    <>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img
      ref={ref}
      alt="Изображение на листе"
      loading="lazy"
      decoding="async"
      className={s.photo}
      onClick={()=>{const img=modal.current!.querySelector("img")!;img.src=ref.current!.src;modal.current!.showModal()}}
      style={card?{width:"100%",height:180,objectFit:"contain",cursor:"zoom-in"}:{ left, top: top - offset, width, height,pointerEvents:"auto",cursor:"zoom-in" }}
    />
    <dialog className={s.photoZoom} ref={modal} onClick={()=>modal.current?.close()} onCancel={e=>e.stopPropagation()}>
      <img alt="Увеличенная фотография"/>
    </dialog></>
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
export default function SheetPage({ sheet, start, zoom,a,b,choose,freeze }: { a:Point;b:Point;freeze:Point;choose:(p:Point,extend:boolean)=>void;sheet: Sheet; start: number; zoom: number }) {
  const scroller=useRef<HTMLDivElement>(null);
  const [size,resize]=useState([0,0]);
  useEffect(()=>{const o=new ResizeObserver(([e])=>resize([e.contentRect.width,e.contentRect.height]));o.observe(scroller.current!);return ()=>o.disconnect()},[]);
  useEffect(()=>{scroller.current?.querySelector<HTMLElement>('[data-point="'+a.join("-")+'"]')?.scrollIntoView({block:"nearest",inline:"nearest"})},[a]);
  const [excluded,exclude]=useState<number[]>([]);
  const { x, y, pictures, styles, merges, sourceColumns } = useMemo(()=>{
    const layout=sheet.layout??plainLayout(sheet.rows),x=[...layout.x],y=[...layout.y];
    const sourceColumns=x.slice(1).map((right,i)=>right>layout.x[i]?i:-1).filter(i=>i>=0);
    const hidden=new Set(excluded);
    const pictures=layout.pictures.flatMap(photo=>{
      const j=layout.x.findIndex(right=>right>photo.left)-1;
      if(hidden.has(j))return [];
      const shift=excluded.reduce((total,i)=>total+(i<j ? layout.x[i+1]-layout.x[i] : 0),0);
      return [{...photo,left:photo.left-shift}];
    });
    for(let i=0;i<x.length-1;i++)x[i+1]=x[i]+(hidden.has(i)?0:layout.x[i+1]-layout.x[i]);
    while(x.at(-1)!<size[0]/zoom-40)x.push(x.at(-1)!+76);
    while(y.at(-1)!<size[1]/zoom-23)y.push(y.at(-1)!+22);
    return {...layout,x,y,pictures,sourceColumns};
  },[sheet,size,zoom,excluded]);
  const originalCols=(sheet.layout?.x.length??1)-1;
  const between=(n:number,k:number)=>n>=Math.min(a[k],b[k])&&n<=Math.max(a[k],b[k]);
  const cols = x.length - 1,
    rows = y.length - 1,
    end = Math.min(start + 100, rows);
  const top = y[start];
  const width = Math.max(x[cols], ...pictures.map((p) => p.left + p.width));
  const height = (end === rows ? Math.max(y[end], ...pictures.map((p) => p.top + p.height)) : y[end]) - top;
  const columns = Array.from({ length: cols }, (_, j) => j).filter((j) => x[j + 1] > x[j]);
  const pinned=Math.min(start,freeze[0]);
  const visibleRows = [...Array.from({length:pinned},(_,i)=>i),...Array.from({ length: end - start }, (_, i) => i + start)].filter((i) => y[i + 1] > y[i]);
  const covered = new Set<number>();
  const spans = new Map<number, { w: number; h: number; source: number; col: number }>();
  for (const merge of merges) {
    const r = merge.s.r,
      c = merge.s.c,
      lastRow = merge.e.r,
      lastCol = merge.e.c;
    if (r >= end || lastRow < start || lastCol >= cols || lastRow >= rows || c < 0 || r < 0) continue;
    const first = Math.max(start, r);
    const startCol=columns.find(j=>j>=c && j<=lastCol);
    if(startCol===undefined)continue;
    spans.set(first * cols + startCol, { w: x[lastCol + 1] - x[c], h: y[lastRow + 1] - y[first], source: r, col:c });
    for (let i = first; i <= Math.min(lastRow, end - 1); i++) {
      for (let j = c; j <= lastCol; j++) if (i !== first || j !== startCol) covered.add(i * cols + j);
    }
  }
  return (
    <>
    {sourceColumns.length>0 && <div className="panda-columns-host">
      <ColumnMenu labels={sourceColumns.map(column)} checked={sourceColumns.map(i=>!excluded.includes(i))}
        count={sourceColumns.filter(i=>!excluded.includes(i)).length} onReset={()=>exclude([])}
        onToggle={index=>{
          const i=sourceColumns[index];
          exclude(old=>old.includes(i)?old.filter(k=>k!==i):[...old,i]);
        }}/>
    </div>}
    <div ref={scroller} className={s.sheet}
      onScroll={e=>{const el=e.currentTarget;el.style.setProperty("--dx",el.scrollLeft/zoom+"px");el.style.setProperty("--dy",el.scrollTop/zoom+"px")}}
      onKeyDown={e=>{
        if(!["ArrowUp","ArrowDown","ArrowRight","ArrowLeft"].includes(e.key))return;
        e.preventDefault();
        choose([Math.max(start,Math.min(end-1,b[0]+Number(e.key==="ArrowDown")-Number(e.key==="ArrowUp"))),Math.max(0,Math.min(cols-1,b[1]+Number(e.key==="ArrowRight")-Number(e.key==="ArrowLeft")))],e.shiftKey)
      }} tabIndex={0} aria-label={sheet.name}>
      <div className={s.plane} role="table" aria-label={sheet.name} style={{ width: width + 40, zoom }}>
        <div className={s.letters} role="row">
          <div role="columnheader" className={s.corner} />
          {columns.map((j) => (
            <div role="columnheader" key={j} data-selected={between(j,1)} style={{ width: x[j + 1] - x[j],...(j<freeze[1]?{transform:"translateX(var(--dx,0px))",zIndex:1}:{}) }}>
              {column(j)}
            </div>
          ))}
        </div>
        <div className={s.surface} style={{ height:height+y[pinned] }}>
          <div className={s.numbers}>
            {visibleRows.map((i) => (
              <div role="rowheader" key={i} data-selected={between(i,0)} style={{ height: y[i + 1] - y[i],...(i<freeze[0]?{position:"relative",transform:"translateY(var(--dy,0px))",zIndex:1}:{}) }}>
                {i + 1}
              </div>
            ))}
          </div>
          <div className={s.cells} style={{ width, height:height+y[pinned] }}>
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
                      data-point={i+"-"+j} data-selected={between(i,0)&&between(j,1)}
                      onMouseDown={e=>{if(e.button===0){e.preventDefault();scroller.current?.focus({preventScroll:true});choose([i,j],e.shiftKey)}}}
                      onMouseEnter={e=>{if(e.buttons===1)choose([i,j],true)}}
                      style={{
                        left: x[j],
                        top:i<start?y[i]:y[i]-top+y[pinned],
                        width: span?.w ?? x[j + 1] - x[j],
                        height: span?.h ?? y[i + 1] - y[i],
                        ...(j<originalCols?styles[source * originalCols + (span?.col??j)]:{}),
                        ...(i<freeze[0]||j<freeze[1]?{zIndex:1+Number(i<freeze[0]&&j<freeze[1]),transform:"translate("+(j<freeze[1]?"var(--dx,0px)":"0px")+","+(i<freeze[0]?"var(--dy,0px)":"0px")+")"}:{}),
                      }}
                    >
                      {sheet.rows[source]?.[span?.col??j]}
                    </div>
                  );
                })}
              </div>
            ))}
            {pictures.map(
              (p, i) =>
                p.top < top + height && p.top + p.height > top && <Photo key={i} photo={p} offset={top-y[pinned]} />,
            )}
          </div>
        </div>
      </div>
    </div></>
  );
}
