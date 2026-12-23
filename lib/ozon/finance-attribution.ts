import { allocateInvoice, accumulateMoney } from '../wb/invoice-allocation';

type Link={sku:string;offer_id:string|null;master_code:string|null};
export function resolveFinanceSku(links:Link[],observed:Link[],products:{offer_id:string|null;master_code:string|null}[]){
 const bySku=new Map(links.map(x=>[String(x.sku),x]));
 const owners=new Map<string,Set<string>>();
 for(const item of [...products,...links,...observed]){
  if(!item.offer_id||!item.master_code)continue;
  const known=owners.get(item.offer_id)??new Set<string>();
  known.add(item.master_code);
  owners.set(item.offer_id,known);
 }
 for(const row of observed){
  const key=String(row.sku),old=bySku.get(key);
  if(!row.offer_id||!row.master_code||owners.get(row.offer_id)?.size!==1)continue;
  if(old?.master_code&&old.master_code!==row.master_code)continue;
  const previous=old?.offer_id&&owners.get(old.offer_id);
  if(previous&&(previous.size!==1||!previous.has(row.master_code)))continue;
  bySku.set(key,{...row,sku:key});
 }
 return bySku;
}

// Only verified campaign days can move a Seller charge out of the common pool.
export function splitSellerClicks(charges:{day:string;type_id:string;amount:number|string}[],
 campaigns:{day:string;sku:string;expense:number|string}[],links:Map<string,Link>,
 covered:Set<string>,expectedCents:number){
 const splits=new Map<string,number>();
 const invoices=new Map<string,number>();
 for(const c of charges)if(String(c.type_id)==='41')
   invoices.set(c.day,(invoices.get(c.day)??0)+Math.round(Number(c.amount)*100));
 if([...invoices.values()].reduce((s,v)=>s+v,0)!==expectedCents)return splits;
 for(const [day,cents] of invoices){
   if(!covered.has(day)||!cents)continue;
   const weights=new Map<string,number>();
   for(const row of campaigns){
     if(row.day!==day)continue;
     const sku=String(row.sku);
     const key=links.get(sku)?.offer_id||'SKU:'+sku;
     weights.set(key,(weights.get(key)??0)+Math.round(Number(row.expense)*10000));
   }
   accumulateMoney(splits,allocateInvoice(cents/100,weights));
 }
 return splits;
}
