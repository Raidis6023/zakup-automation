import { appearanceNames } from "./appearance";
import { byId, markets, sources, type Market, type Entry } from "./catalog";

export type EventRow = {
  id:string; op:string; at:string; action:string; stage:string; entry:Entry; market:Market;
  duration?:number; reason?:string;
};
const actions: Record<string,string[]> = {
  "sku.list":["read"], "sku.search":["search"],"sku.filter":["status","market","reset"],
  "sku.new":["read"],
  "sku.preview":["open"], "mp.heatmap":["read","period","article"],
  "proc.transport":["details","container","truck_90","truck_100"],"proc.draft":["create"],"proc.demand":["calculate"],
  "proc.handoff":["submit"],"ved.accept":["accept"],"admin.scheduler":["diagnose"],
};
const keys = new Set(["id","op","at","action","stage","entry","market","duration","reason"]);
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export function parseBatch(raw: unknown, admin: boolean, now=Date.now()): EventRow[] | null {
  if (!Array.isArray(raw) || raw.length<1 || raw.length>24) return null;
  for (const e of raw) {
    if (!e || typeof e!=="object" || Object.keys(e).some(k=>!keys.has(k)) ||
        !["id","op","at","action","stage","entry","market"].every(k=>typeof e[k]==="string"&&e[k].length<=40) ||
        !uuid.test(e.op) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(e.at) ||
        !(Date.parse(e.at)>=now-600000 && Date.parse(e.at)<=now+30000) ||
        !Object.hasOwn(sources,e.entry) || e.entry==="system" || (e.market!==""&&!Object.hasOwn(markets,e.market)) ||
        (e.duration!==undefined&&(!Number.isInteger(e.duration)||e.duration<0||e.duration>3600000)) ||
        ![undefined,"empty","network","data","unknown","retry","unlinked","validation","permission"].includes(e.reason)) return null;
    const tool=byId.get(e.id);
    if (!tool || tool.state==="disabled" || e.id.startsWith("chat.") || (e.id.startsWith("admin.")&&!admin)) return null;
    if(e.id==="task.manage"&&e.stage==="ack"){
      if(!["create","take","finish","accept","cancel"].includes(e.action)||e.market||
         !["home","tasks","link"].includes(e.entry)||e.reason||e.duration!==undefined)return null;
    }else if(e.id==="settings.appearance"&&e.stage==="result"){
      if(!Object.hasOwn(appearanceNames,e.action)||e.market||e.reason||e.duration!==undefined)return null;
    } else if (e.stage==="visit"||e.stage==="exposure") {
      if (e.action!=="page"&&!(e.action==="admin_page"&&admin&&e.id==="task.manage")&&e.action!=="command") return null;
    } else {
      if (!actions[e.id]?.includes(e.action) || !["start","error","empty","result","cancel","denied","partial"].includes(e.stage)) return null;
      if (["proc.demand","proc.draft","proc.handoff","ved.accept"].includes(e.id)&&!["error","denied","cancel"].includes(e.stage)) return null;
      if (e.id==="mp.heatmap"&&!e.market) return null;
    }
  }
  return raw as EventRow[];
}

export async function limitedJson(request: Request, limit=12288) {
  if (request.headers.get("sec-fetch-site")==="cross-site" ||
      request.headers.get("content-type")?.split(";")[0].trim()!=="application/json" ||
      Number(request.headers.get("content-length"))>limit || !request.body) return null;
  const stream=request.body.getReader();
  const bytes=new Uint8Array(limit);
  let offset=0;
  for (;;) {
    const {done,value}=await stream.read();
    if (done) break;
    if (offset+value.byteLength>limit) { await stream.cancel();return null; }
    bytes.set(value,offset); offset+=value.byteLength;
  }
  try { return JSON.parse(new TextDecoder().decode(bytes.subarray(0,offset))); } catch {return null;}
}
