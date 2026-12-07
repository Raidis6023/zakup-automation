import "server-only";
import {createHash} from "node:crypto";
type Cached={fingerprint:string;token:string;until:number};
const root=globalThis as typeof globalThis & {__pandaPerformanceToken?:Cached;__pandaPerformanceTokenPending?:{fingerprint:string;promise:Promise<string>};__pandaPerformanceTokenLimit?:{fingerprint:string;until:number}};
export class PerformanceTokenFailure extends Error{
 readonly path="/api/client/token";
 constructor(readonly status:number,readonly retryAt:number|null){super("Performance token: HTTP "+status);}
}
export async function getPerformanceToken(id:string,secret:string):Promise<string>{
 const fingerprint=createHash("sha256").update(id).update("\0").update(secret).digest("hex");
 const cached=root.__pandaPerformanceToken,limited=root.__pandaPerformanceTokenLimit;
 if(cached?.fingerprint===fingerprint&&cached.until>Date.now())return cached.token;
 if(limited?.fingerprint===fingerprint&&limited.until>Date.now())throw new PerformanceTokenFailure(429,limited.until);
 if(root.__pandaPerformanceTokenPending?.fingerprint===fingerprint)return root.__pandaPerformanceTokenPending.promise;
 const promise=(async()=>{
  const response=await fetch("https://api-performance.ozon.ru/api/client/token",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json","Accept":"application/json"},
   body:JSON.stringify({client_id:id,client_secret:secret,grant_type:"client_credentials"}),signal:AbortSignal.timeout(20000)});
  if(!response.ok){
   let until:null|number=null;
   if(response.status===429){
    const raw=response.headers.get("Retry-After")??response.headers.get("x-ratelimit-retry"),now=Date.now();
    const at=raw&&/^\d+(?:\.\d+)?$/.test(raw)?now+Math.ceil(Number(raw)*1000):Date.parse(raw??"");
    until=Number.isFinite(at)&&at>now&&at<now+7*86400000?at+2000:now+900000;
    root.__pandaPerformanceTokenLimit={fingerprint,until};
   }
   throw new PerformanceTokenFailure(response.status,until);
  }
  const value=await response.json() as {access_token?:string;expires_in?:number|string};
  if(typeof value.access_token!=="string"||!value.access_token)throw Error("No token in Performance authorization");
  const seconds=Number(value.expires_in);
  if(Number.isFinite(seconds)&&seconds>60)root.__pandaPerformanceToken={fingerprint,token:value.access_token,until:Date.now()+Math.min(seconds-60,86400)*1000};
  return value.access_token;
 })();
 root.__pandaPerformanceTokenPending={fingerprint,promise};
 try{return await promise;}finally{if(root.__pandaPerformanceTokenPending?.promise===promise)delete root.__pandaPerformanceTokenPending;}
}
