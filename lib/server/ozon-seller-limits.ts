import "server-only";
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
type Gate={tail:Promise<void>;last:number;paths:Map<string,number>;until:number;penalties?:Map<string,number>;remaining?:Map<string,number>};
const root=globalThis as typeof globalThis & {__pandaSellerGate?:Gate};
const gate:Gate=root.__pandaSellerGate??={tail:Promise.resolve(),last:0,paths:new Map(),until:0};
export class OzonRateLimited extends Error{
 readonly retryAt:string;
 constructor(readonly path:string,until:number,readonly actual=false){super("Ozon Seller "+path+" HTTP 429: превышен лимит запросов");this.name="OzonRateLimited";this.retryAt=new Date(until).toISOString();}
}
export async function reserveSellerSlot(path:string){
 let release!:()=>void;
 const preceding=gate.tail;gate.tail=new Promise<void>(resolve=>{release=resolve;});
 await preceding;
 try{
  const spacing=path==="/v1/analytics/stocks"?4000:path.includes("supply-order")?1500:1100;
  if(gate.until-Date.now()>5000)throw new OzonRateLimited(path,gate.until);
  const wait=Math.max(0,gate.until-Date.now(),gate.last+1100-Date.now(),(gate.paths.get(path)??0)+spacing-Date.now());
  if(wait)await sleep(wait);
  gate.last=Date.now();gate.paths.set(path,gate.last);
 }finally{release();}
}
export function noteSellerLimit(path:string,response:Response,fallbackMs=30000){
 const now=Date.now(),raw=response.headers.get("retry-after")??response.headers.get("x-ratelimit-retry");
 const remote=raw&&/^\d+(?:\.\d+)?$/.test(raw)?now+Math.ceil(Number(raw)*1000):raw?Date.parse(raw):NaN;
 const penalties=gate.penalties??=new Map();
 const count=Math.min(5,(penalties.get(path)??0)+1);penalties.set(path,count);
 const until=Math.max(now+Math.min(300000,fallbackMs*2**(count-1)),Number.isFinite(remote)&&remote<=now+7*86400000?remote:0);
 gate.until=Math.max(gate.until,until);
 return new OzonRateLimited(path,gate.until,true);
}

// A remaining count of zero does not establish a method-specific quota scope.
// Retain the conservative shared gate and never shorten a provider cooldown.
export function observeSellerQuota(path:string,response:Response){
 if(!response.ok)return;
 gate.penalties?.delete(path);
 const raw=response.headers.get("ratelimit-remaining")??response.headers.get("x-ratelimit-remaining");
 if(raw===null||!/^\d+$/.test(raw))return;
 const n=Number(raw);if(!Number.isSafeInteger(n))return;
 (gate.remaining??=new Map()).set(path,n);
 if(n===0)gate.until=Math.max(gate.until,Date.now()+30000);
}
