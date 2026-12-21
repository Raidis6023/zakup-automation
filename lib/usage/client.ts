"use client";
import type { Entry,Market } from "./catalog";
import type { EventRow } from "./protocol";

let enabled:boolean|undefined;
let queue: EventRow[]=[];
let timer: ReturnType<typeof setTimeout> | undefined;
let source:Entry="direct";
export function setSource(value:Entry) { source=value; }
export function setEnabled(value:boolean | undefined) {
  const started=value&&!enabled;
  enabled=value;
  if (!value) queue=[];
  else schedule();
  if(started&&typeof window!=="undefined")window.dispatchEvent(new Event("panda-usage-started"));
}
export function observeAppearance(code:string) {
  let last="";
  function show(){
    if(!enabled||document.hidden)return;
    const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
    if(last!==today){last=today;track("settings.appearance",code,"result",{entry:"direct"});}
  }
  function start(){last="";show();}
  const frame=requestAnimationFrame(show);
  const timer=setInterval(show,300000);
  document.addEventListener("visibilitychange",show);
  window.addEventListener("panda-usage-started",start);
  return ()=>{cancelAnimationFrame(frame);clearInterval(timer);
    document.removeEventListener("visibilitychange",show);window.removeEventListener("panda-usage-started",start);};
}
export function operation() {
  try {
    return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
      (v,i)=>([4,6,8,10].includes(i)?"-":"")+v.toString(16).padStart(2,"0")).join("");
  } catch { return ""; }
}
function schedule() {
  if (enabled&&!timer&&queue.length) timer=setTimeout(flush,1400);
}
export function flush() {
  clearTimeout(timer); timer=undefined;
  if (!enabled||!queue.length) return;
  const rows=queue.splice(0,20);
  schedule();
  const send=(retry:boolean) => {
    if (!enabled) return;
    void fetch("/api/usage",{method:"POST",body:JSON.stringify(rows),keepalive:true,
      referrerPolicy:"no-referrer",headers:{"Content-Type":"application/json"}})
      .then(r=>{if(r.status===410)setEnabled(false);if(r.status>=500)throw Error();})
      .catch(()=>{if(retry)setTimeout(()=>send(false),4000);});
  };
  send(true);
}
export function track(id:string,action:string,stage="result",extra:Partial<Pick<EventRow,"op"|"entry"|"market"|"reason"|"duration">>={}) {
  if (typeof window==="undefined" || enabled===false || queue.length>=96 ||
      (["visit","exposure","result","empty"].includes(stage)&&document.visibilityState!=="visible")) return;
  const op=extra.op??operation();
  if (!op) return;
  queue.push({id,action,stage,at:new Date().toISOString(),market:"",entry:source,...extra,op});
  schedule();
}
export function currentEntry() { return source; }

// Cross-origin requests can send the same origin-only Referer for every page.
// Identify the calling UI on this request alone, using a standard Supabase
// client header. No URL, task ID, user data or extra write goes to analytics.
export function markTaskClient(request: {setHeader(name:string,value:string):unknown}, action:string) {
  if (!enabled || !["create","take","finish","accept","cancel"].includes(action)) return;
  const path=location.pathname;
  const ui=path==="/"||path==="/admin"?"home":path==="/tasks"||path==="/admin/tasks"?"tasks":"link";
  try { request.setHeader("x-client-info","panda-"+ui); }
  catch { /* A missing source must not block a task. */ }
  return ()=>track("task.manage",action,"ack",{entry:ui});
}

export function marketCode(m:string): Market {
  return m==="ozon"||m==="wildberries" ? m : m==="yandex-market"||m==="yandex_market" ? "yandex_market":"";
}

// Visible reading time is continuous. An intentional interaction with the result also counts.
export function onRead(node: Element, done:()=>void, delay=5000) {
  let visible=false, fired=false, timeout:ReturnType<typeof setTimeout>|undefined;
  function finish() {
    if (fired || !node.isConnected || document.hidden || !node.getClientRects().length) return;
    fired=true; done(); cleanup();
  }
  function refresh() {
    clearTimeout(timeout);
    if (visible&&!document.hidden&&!fired) timeout=setTimeout(finish,delay);
  }
  const observer=new IntersectionObserver(items=>{visible=items.some(item=>item.isIntersecting&&item.intersectionRatio>0);refresh();});
  observer.observe(node);
  const intent=(e:Event)=>{if(e.isTrusted)finish();};
  node.addEventListener("click",intent);
  node.addEventListener("keydown",intent);
  document.addEventListener("visibilitychange",refresh);
  function cleanup(){
    observer.disconnect(); clearTimeout(timeout);
    node.removeEventListener("click",intent);
    node.removeEventListener("keydown",intent);
    document.removeEventListener("visibilitychange",refresh);
  }
  return cleanup;
}
