import "server-only";
const root=globalThis as typeof globalThis & {__pandaOperationLocks?:Set<string>};
const locks=root.__pandaOperationLocks??=new Set<string>();
export async function exclusiveOperation<A,B>(key:string,work:()=>Promise<A>,busy:()=>B):Promise<A|B>{
  if(locks.has(key))return busy();
  locks.add(key);try{return await work()}finally{locks.delete(key)}
}
export function busyResponse(){return Response.json({ok:false,code:"SYNC_BUSY",retryAt:new Date(Date.now()+60_000).toISOString()},{status:409})}
