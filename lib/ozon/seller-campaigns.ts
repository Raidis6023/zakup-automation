import {allocateInvoice,accumulateMoney} from "../wb/invoice-allocation";

type Item={sku:string;expense:number};
type Charge={day:string;type_id:"41"|"54";campaign:string|null;cents:number;gross:number;valid:boolean;items:Item[]};
export type SellerCampaigns={days:string[];awaiting:string[];charges:Charge[]};
type Daily={day:string;type_id:string;amount:number|string};
export function sellerPlan(data:SellerCampaigns,day:string){
 const rows=data.charges.filter(c=>c.day===day&&c.cents!==0);
 const clicks=rows.filter(c=>c.type_id==="41"&&c.valid&&/^\d{4,20}$/.test(c.campaign??""));
 return {published:data.days.includes(day),ids:clicks.map(c=>c.campaign!),
   missing:clicks.filter(c=>!c.items.length).map(c=>c.campaign!),
   costs:new Map(clicks.map(c=>[c.campaign!,c.gross])),
   orders:rows.some(c=>c.type_id==="54"),invalid:rows.some(c=>!c.valid||!/^\d{4,20}$/.test(c.campaign??""))};
}

// The day and campaign form an indivisible attribution boundary. A refund
// changes the signed invoice, never the Performance proportions.
export function settleSeller(data:SellerCampaigns,daily:Daily[],links:ReadonlyMap<string,{offer_id:string|null}>,
 orders:{day:string;rows:Item[]}[]){
 const coverage=new Set(data.days),split=new Map<string,number>(),appliedDaily=new Map<string,number>();
 for(const day of data.awaiting)coverage.delete(day);
 let orderCents=0;
 const balances=new Map<string,number>();
 for(const r of daily)if(["41","54"].includes(String(r.type_id))){
   const k=r.day+":"+r.type_id;
   balances.set(k,(balances.get(k)??0)+Math.round(Number(r.amount)*100));
 }
 const seen=new Set<string>();
 for(const c of data.charges){
   const k=c.day+":"+c.type_id,identity=k+":"+c.campaign;
   if(seen.has(identity)||!Number.isSafeInteger(c.cents))throw Error("Повтор или некорректная сумма начисления Ozon");
   seen.add(identity);
   balances.set(k,(balances.get(k)??0)-c.cents);
 }
 for(const [key,balance] of balances)if(balance!==0)coverage.delete(key.split(":")[0]);
 for(const c of data.charges){
   if(!c.cents)continue;
   const order=c.type_id==="54";
   // The CPO export contains SKU totals for the day, not per-campaign weights.
   const rows=order?orders.find(o=>o.day===c.day)?.rows:c.items;
   // Do not scale a partial or out-of-date CPO report to the invoice.
   if(order&&rows&&rows.reduce((n,x)=>n+Math.round(x.expense*100),0)!==-c.cents){
     coverage.delete(c.day);continue;
   }
   if(!data.days.includes(c.day)||!c.valid||!/^\d{4,20}$/.test(c.campaign??"")||
     balances.get(c.day+":"+c.type_id)!==0||!rows?.length||
     (order&&data.charges.some(x=>x!==c&&x.day===c.day&&x.type_id==="54"&&x.cents!==0))){
     coverage.delete(c.day);continue;
   }
   const weights=new Map<string,number>();
   let unknown=false;
   for(const r of rows){
     if(!r.expense)continue;
     const offer=links.get(String(r.sku))?.offer_id;
     if(!offer||!Number.isFinite(r.expense)||r.expense<0){unknown=true;break;}
     weights.set(offer,(weights.get(offer)??0)+r.expense);
   }
   if(unknown||!weights.size){coverage.delete(c.day);continue;}
   const parts=allocateInvoice(c.cents/100,weights);
   if([...parts.values()].reduce((s,v)=>s+Math.round(v*100),0)!==c.cents)throw Error("Нарушен баланс кампании Seller");
   accumulateMoney(split,parts);
   appliedDaily.set(c.day,(appliedDaily.get(c.day)??0)+c.cents);
   if(order)orderCents+=c.cents;
 }
 return {coverage,split,appliedDaily,orderCents};
}
