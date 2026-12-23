// Apportion the common ledger charge only. Campaign data are weights, never expenses.
export function allocateInvoice(amount: number, weights: Map<string,number>) {
  const result = new Map<string,number>();
  const cents = Math.round(amount*100);
  const parts = [...weights].filter(([,n]) => n > 0 && Number.isFinite(n));
  const total = parts.reduce((n,[,v])=>n+v,0); // retained at source precision for storage
  if(!total || !cents) return result;
  const shares = parts.map(([nm,n])=>{
    const exact = cents*(n/total);
    return { nm, whole: Math.floor(exact), remainder: exact-Math.floor(exact) };
  });
  const left = cents - shares.reduce((a,s)=>a+s.whole,0);
  shares.sort((a,b)=>b.remainder-a.remainder || a.nm.localeCompare(b.nm));
  shares.forEach((s,i)=>result.set(s.nm,(s.whole+Number(i<left))/100));
  return result;
}

export function promotionAllocation(common:number, items:ReadonlyArray<{nm_id:number;spend:number}>,
  direct:ReadonlyMap<string,number>, complete:boolean, financeReady:boolean) {
  const weights = new Map<string,number>();
  for (const {nm_id,spend} of items) {
    if (!Number.isSafeInteger(nm_id) || nm_id<=0 || !Number.isFinite(spend) || spend<=0) continue;
    const nm=String(nm_id);
    // Ad statistics are numeric(18,2). Sum exact cents to keep the same weights
    // when the database aggregates campaign rows for the background replay.
    weights.set(nm,(weights.get(nm)??0)+Math.round(spend*100));
  }
  const split = financeReady ? allocateInvoice(common,weights) : new Map<string,number>();
  const state:"pending"|"provisional"|"confirmed" = !financeReady || (Math.round(common*100)!==0 && !split.size)
    ? 'pending' : complete ? 'confirmed' : 'provisional';
  function attributed(nm:string) {
    if (!financeReady) return null;
    if (!direct.has(nm) && (state==='pending' || (state==='provisional' && !weights.has(nm)))) return null;
    // Direct invoice lines were already charged in the article's net result.
    return Math.round(((split.get(nm)??0)+(direct.get(nm)??0))*100)/100;
  }
  return {state,split,attributed};
}

// Sunday charges in the WB statement cover a calendar week. Use its fixed
// campaign weights even if the user opens only Sunday or crosses a month.
export function invoiceStart(day:string){
  const date=new Date(day+'T00:00:00Z');
  if(date.getUTCDay()===0)date.setUTCDate(date.getUTCDate()-6);
  return date.toISOString().slice(0,10);
}

export function accumulateMoney(target:Map<string,number>,parts:ReadonlyMap<string,number>){
  for(const [key,value] of parts)
    target.set(key,(Math.round((target.get(key)??0)*100)+Math.round(value*100))/100);
}
