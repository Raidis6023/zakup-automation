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
 // A renamed offer may have no recent order. Only a single current offer
 // of the same ENOT can replace a retired label. Never infer from a title.
 const current=new Map<string,Set<string>>();
 for(const p of products)if(p.master_code&&p.offer_id){
   const ids=current.get(p.master_code)??new Set<string>();
   ids.add(p.offer_id);current.set(p.master_code,ids);
 }
 for(const [sku,link] of bySku){
   if(!link.master_code||observed.some(o=>String(o.sku)===sku))continue;
   const offers=current.get(link.master_code);
   if(offers?.size!==1)continue;
   const offer=[...offers][0];
   if(owners.get(offer)?.size!==1||products.some(p=>p.offer_id===link.offer_id))continue;
   bySku.set(sku,{...link,offer_id:offer});
 }
 return bySku;
}

// A completed download is not proof of full CPC coverage. Compare money per day
// before rounding allocations. Never spread missing SKU spend over other products.
export function reconciledDays(days:Set<string>,charges:{day:string;type_id:string;amount:number|string}[],
 campaigns:{day:string;sku:string;expense:number|string}[],links:Map<string,Link>){
 const totals=new Map<string,number>(),billed=new Map<string,number>(),valid=new Set(days);
 for(const row of charges)if(String(row.type_id)==='41')
   billed.set(row.day,(billed.get(row.day)??0)-Math.round(Number(row.amount)*100));
 for(const row of campaigns){
   const value=Number(row.expense);
   if(!Number.isFinite(value)||value<0||(value>0&&!links.get(String(row.sku))?.offer_id))valid.delete(row.day);
   totals.set(row.day,(totals.get(row.day)??0)+value);
 }
 for(const day of days)if((billed.get(day)??0)!==Math.round((totals.get(day)??0)*100))valid.delete(day);
 return valid;
}

// Only verified campaign days can move a Seller charge out of the common pool.
export function splitSellerClicks(charges:{day:string;type_id:string;amount:number|string}[],
 campaigns:{day:string;sku:string;expense:number|string}[],links:Map<string,Link>,
 covered:Set<string>,expectedCents:number, published=covered, allocated=new Map<string,number>()){
 const splits=new Map<string,number>();
 const invoices=new Map<string,number>();
 for(const c of charges)if(String(c.type_id)==='41')
   invoices.set(c.day,(invoices.get(c.day)??0)+Math.round(Number(c.amount)*100));
 if([...invoices.values()].reduce((s,v)=>s+v,0)!==expectedCents)return splits;
 for(const [day,cents] of invoices){
   if(!published.has(day)||cents>=0)continue;
   // A mixed invoice or reversal must remain intact for reconciliation.
   if(charges.filter(c=>String(c.type_id)==='41'&&c.day===day).length!==1)continue;
   let total=0,invalid=false;
   const weights=new Map<string,number>();
   for(const row of campaigns){
     if(row.day!==day)continue;
     const sku=String(row.sku);
     const amount=Math.round(Number(row.expense)*10000);
     if(!Number.isSafeInteger(amount)||amount<0){invalid=true;break}
     total+=amount;
     const key=links.get(sku)?.offer_id;
     if(key)weights.set(key,(weights.get(key)??0)+amount);
   }
   if(invalid||!weights.size)continue;
   const known=[...weights.values()].reduce((sum,n)=>sum+n,0);
   // Source rows may carry four decimal places, invoices only two.
   // Permit no more than half a kopeck of rounding per mapped product.
   const roundingOnly=known===total&&Math.abs(total+cents*100)<=weights.size*50;
   // A positive balancing entry is safe only for a complete SKU mapping.
   // The report posts the opposite transfer to common charges, never a second bill.
   if(known!==total&&Math.round(total/100)>-cents)continue;
   const applied=covered.has(day)||roundingOnly?cents:-Math.round(known/100);
   if(!applied)continue;
   allocated.set(day,applied);
   accumulateMoney(splits,allocateInvoice(applied/100,weights));
 }
 return splits;
}
