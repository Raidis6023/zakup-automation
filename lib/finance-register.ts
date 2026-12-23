// Every number is checked in minor currency units. No API requests, no writes.
export function verifyPublishedDays(
  days: {day:string;actual:number;record_count:number;amount:number}[],
  ledger: {amount:number|string}[]
){
  const seen=new Set<string>();
  const cents=(v:number|string)=>{
    const n=Math.round(Number(v)*100);
    if(v==null||v===""||!Number.isSafeInteger(n))throw Error("Некорректная сумма Seller");
    return n;
  };
  let total=0;
  for(const d of days){
    if(seen.has(d.day)||!Number.isSafeInteger(d.actual)||d.actual!==d.record_count)
      throw Error("Неполный или повторный снимок Seller за "+d.day);
    seen.add(d.day);
    total+=cents(d.amount);
  }
  if(!Number.isSafeInteger(total)||ledger.reduce((s,r)=>s+cents(r.amount),0)!==total)
    throw Error("Сумма начислений Seller расходится с дневным реестром. Повторите сверку.");
  return total;
}

export function periodProfit(values:(number|null)[],unallocated:number,missingDays:number){
  if(missingDays||!values.length||values.some(x=>x===null||!Number.isFinite(x))||!Number.isFinite(unallocated))return null;
  return (values.reduce<number>((sum,x)=>sum+Math.round(x!*100),0)+Math.round(unallocated*100))/100;
}
