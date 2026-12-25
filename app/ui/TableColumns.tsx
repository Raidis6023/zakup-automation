"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import SettingsIcon from "./SettingsIcon";
import "./table-columns.css";

const selector = "table, .ym-products-table";
type Target = { table: HTMLElement; host: HTMLElement; key: number };

// Include asynchronously mounted tables, nested details and modal tables.
// Only the empty mount point is owned here. React owns the controls.
export default function TableColumns() {
  const [targets, setTargets] = useState<Target[]>([]);
  useEffect(() => {
    const mounted = new Map<HTMLElement, Target>();
    let serial = 0;
    function discover() {
      let changed = false;
      for (const [table, {host}] of mounted) {
        if (table.isConnected && host.isConnected) continue;
        host.remove();
        mounted.delete(table);
        changed = true;
      }
      document.querySelectorAll<HTMLElement>(selector).forEach(table => {
        if (mounted.has(table)) return;
        const slot = table.matches(".unit-pilot-table")
          ? table.closest(".unit-pilot")?.querySelector(".unit-toolbar-right") : null;
        const host = document.createElement(slot ? "span" : table instanceof HTMLTableElement && !table.caption ? "caption" : "div");
        host.className = "panda-columns-host";
        if (slot) slot.append(host);
        else if (table instanceof HTMLTableElement) {
          if (table.caption) table.caption.append(host);
          else table.prepend(host);
        } else table.before(host);
        mounted.set(table,{table,host,key:++serial});
        changed = true;
      });
      if (changed) setTargets([...mounted.values()]);
    }
    const observer = new MutationObserver(records => {
      if (records.some(r => [...r.addedNodes,...r.removedNodes].some(n =>
        n instanceof Element && (n.matches(selector) || n.querySelector(selector))))) discover();
    });
    observer.observe(document.body,{childList:true,subtree:true});
    discover();
    return () => {
      observer.disconnect();
      mounted.forEach(({host}) => host.remove());
    };
  },[]);
  return targets.map(({table,host,key}) => createPortal(<Columns table={table}/>,host,String(key)));
}

type Entry = { node: HTMLElement; start: number; size: number };
function readRows(rows: HTMLTableRowElement[]) {
  const spans: number[] = [];
  const entries: Entry[] = [];
  rows.forEach((row,i) => {
    let col = 0;
    for (const cell of row.cells) {
      while (spans[col] > i) col++;
      const size = cell.colSpan;
      entries.push({node:cell,start:col,size});
      for (let j=0;j<size;j++) spans[col++] = cell.rowSpan ? i + cell.rowSpan : rows.length;
    }
  });
  return entries;
}

function headers(table: HTMLElement) {
  if (!(table instanceof HTMLTableElement))
    return [...table.querySelectorAll<HTMLElement>(".ym-products-table-header > *")].map((node,start)=>({node,start,size:1}));
  return readRows(table.tHead ? [...table.tHead.rows] : [...table.rows].slice(0,1));
}

function names(table: HTMLElement) {
  const labels: string[] = [];
  for (const {node,start,size} of headers(table)) {
    const title = (node.textContent || node.getAttribute("aria-label") || node.querySelector("[aria-label]")?.getAttribute("aria-label") || "")
      .replace(/[↑↓↕]/g,"").replace(/\s+/g," ").trim();
    for (let i=start;i<start+size;i++) labels[i] = title || labels[i] || "Столбец "+(i+1);
  }
  return labels;
}

function applyVisibility(table: HTMLElement, hidden: Set<number>) {
  const changed = new Map<HTMLElement,number>();
  function apply({node,start,size}: Entry) {
    let count = size;
    for (let i=start;i<start+size;i++) if (hidden.has(i)) count--;
    if (count === size) return;
    changed.set(node,size);
    if (!count) node.dataset.columnOff = "true";
    else if (node instanceof HTMLTableCellElement) node.colSpan = count;
  }
  if (table instanceof HTMLTableElement) {
    for (const section  of [table.tHead,...table.tBodies,table.tFoot]) {
      if (section) readRows([...section.rows]).forEach(apply);
    }
    table.querySelectorAll<HTMLElement>(":scope > colgroup > col").forEach((node,start)=>apply({node,start,size:1}));
  } else {
    const tracks = ["95px","140px","minmax(180px,1.1fr)","minmax(110px,.7fr)",...Array(5).fill("150px")];
    table.style.setProperty("--ym-visible",tracks.filter((_,i)=>!hidden.has(i)).join(" "));
    table.dataset.filtered = "true";
    table.querySelectorAll(".ym-products-grid").forEach(row => {
      [...row.children].forEach((node,start)=>apply({node:node as HTMLElement,start,size:1}));
    });
  }
  return () => {
    changed.forEach((size,node)=>{
      delete node.dataset.columnOff;
      if (size>1 && node instanceof HTMLTableCellElement && node.colSpan!==size) node.colSpan=size;
    });
    delete table.dataset.filtered;
    table.style.removeProperty("--ym-visible");
  };
}

function Columns({table}:{table:HTMLElement}) {
  const [labels,setLabels] = useState(()=>names(table));
  const [excluded,setExcluded] = useState<string[]>([]);
  const keys = labels.map((label,i)=>label+"-"+i);
  const visible = keys.filter(key=>!excluded.includes(key)).length;
  useEffect(()=>{
    let restore: (()=>void)|undefined;
    function sync() {
      restore?.();
      const next = names(table);
      setLabels(old=>old.length===next.length && old.every((v,i)=>v===next[i]) ? old : next);
      const indexes = new Set<number>();
      next.forEach((label,i)=>{if(excluded.includes(label+"-"+i)) indexes.add(i)});
      if (indexes.size===next.length && next.length) { setExcluded([]); return; }
      restore = indexes.size ? applyVisibility(table,indexes) : undefined;
    }
    const observer = new MutationObserver(records=>{
      if(records.some(r=>!(r.target as Element).parentElement?.closest(".panda-columns-host") &&
        (excluded.length || (r.target instanceof Element ? r.target : r.target.parentElement)?.closest("thead,.ym-products-table-header") ||
          [...r.addedNodes].some(n=>n instanceof Element && n.matches("thead,.ym-products-table-header,tr"))))) sync();
    });
    observer.observe(table,{subtree:true,childList:true,characterData:true});
    sync();
    return ()=>{observer.disconnect();restore?.()};
  },[table,excluded]);
  if (!labels.length) return null;
  return <ColumnMenu labels={labels} checked={keys.map(k=>!excluded.includes(k))}
    onToggle={i=>setExcluded(old=>old.includes(keys[i])?old.filter(k=>k!==keys[i]):[...old,keys[i]])}
    onReset={()=>setExcluded([])} count={visible}/>;
}

export function ColumnMenu({labels,checked,onToggle,onReset,count}:{
  labels:string[]; checked:boolean[]; onToggle:(i:number)=>void; onReset:()=>void; count:number;
}) {
  const [anchor,setAnchor] = useState<HTMLButtonElement|null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const popup = popupRef.current;
    if (!anchor || !popup) return;
    function place() {
      if (!anchor || !popup) return;
      const rect=anchor.getBoundingClientRect();
      const below=innerHeight-rect.bottom-14, above=rect.top-14;
      const up=below<280 && above>below;
      popup.style.maxHeight=Math.max(80,Math.min(460,up?above:below))+"px";
      popup.style.left=Math.max(8,Math.min(innerWidth-popup.offsetWidth-8,rect.right-popup.offsetWidth))+"px";
      popup.style.top=Math.max(8,up?rect.top-popup.offsetHeight-6:rect.bottom+6)+"px";
    }
    const dismiss=(event:Event)=>{
      if (!popup.contains(event.target as Node) && !anchor.contains(event.target as Node)) setAnchor(null);
    };
    const key=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){event.stopPropagation();setAnchor(null);anchor.focus()}
    };
    place();
    popup.querySelector("button")?.focus({preventScroll:true});
    window.addEventListener("scroll",place,true);
    window.addEventListener("resize",place);
    document.addEventListener("pointerdown",dismiss,true);
    document.addEventListener("focusin",dismiss,true);
    document.addEventListener("keydown",key,true);
    return ()=>{
      window.removeEventListener("scroll",place,true);
      window.removeEventListener("resize",place);
      document.removeEventListener("pointerdown",dismiss,true);
      document.removeEventListener("focusin",dismiss,true);
      document.removeEventListener("keydown",key,true);
    };
  },[anchor]);
  return <>
    <button type="button" className="panda-columns-gear" aria-expanded={!!anchor}
      title="Настройки столбцов" aria-label="Настройки столбцов"
      onClick={e=>{e.stopPropagation();setAnchor(anchor?null:e.currentTarget)}}><SettingsIcon/></button>
    {anchor && createPortal(<div ref={popupRef} className="panda-columns-popup" role="group" aria-label="Видимость столбцов"
      onClick={e=>e.stopPropagation()}>
      <div><strong>Столбцы</strong><button type="button" onClick={onReset}>Показать все</button></div>
      {labels.map((label,i)=><label key={i}>
        <input type="checkbox" checked={checked[i]} disabled={checked[i] && count===1} onChange={()=>onToggle(i)}/>
        {label}
      </label>)}
    </div>,anchor.closest("dialog, .home-shell") || document.body)}
  </>;
}
