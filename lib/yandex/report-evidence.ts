import {safeId} from './cancellation-stage';
import {validDate,type Line} from './finance';
import {isDelivery} from './delivery-ledger';

type Db=ReturnType<typeof import('../supabase/admin').createAdminClient>;
export const factVersion=4;
export type Fact={refunds?:{id:string;sku:string;units:number}[];v?:2|3|typeof factVersion;transferred?:number|null;cancelledUnits?:number;shipment?:string;id:string;sku:string;day:string;shop:string;business:string;program:string;status:string;dated:boolean};

// Match the order ID within its own business. A name, SKU or neighbouring
// order cannot prove a fulfilment model. Never replace a confirmed API value.
export function orderFacts(lines:Line[],business:string,from:string,to:string){
 if(!safeId(business))throw Error('Нет идентификатора бизнеса');
 const facts:Fact[]=[];
 const models=new Map<string,Set<string>>();
 for(const l of lines){
  if(l.source!=='income')continue;
  if(l.reportBusiness&&l.reportBusiness!==business)throw Error('Другой бизнес в отчёте Яндекса');
  // The workbook also contains earlier orders delivered inside this interval.
  const deliveredInRange=l.deliveryDate&&validDate(l.deliveryDate)&&l.deliveryDate>=from&&l.deliveryDate<=to&&l.deliveryDate>=l.orderDate;
  if(!safeId(l.orderId)||!validDate(l.orderDate)||l.orderDate>to||(!deliveredInRange&&l.orderDate<from)||!l.article)continue;
  const shop=safeId(l.reportShop)?l.reportShop:'';
  const program=l.reportBusiness===business&&shop?l.reportProgram??'':'';
  const observed=models.get(l.orderId)??new Set<string>();
  observed.add(shop+'/'+program);models.set(l.orderId,observed);
  facts.push({v:factVersion,transferred:l.quantity,shipment:l.shipmentDate,id:l.orderId,sku:l.article,day:l.orderDate,shop,business,program,status:l.status,
   ...(l.blankTransfer&&!l.deliveryDate?{cancelledUnits:l.deliveredUnits}:{}),
   dated:isDelivery(l)&&!!l.deliveryDate&&validDate(l.deliveryDate)&&l.deliveryDate>=l.orderDate&&(l.deliveredUnits??0)>0});
 }
 const programs=new Map<string,string>();
 for(const f of facts){
  if(models.get(f.id)!.size!==1)f.program='';
  if(f.program==='FBY'||f.program==='FBS')programs.set(f.id,f.program);
 }
 return {facts,programs:[...programs].map(([order_id,program])=>({order_id,program})),
   conflicts:[...models.values()].filter(s=>s.size>1).length};
}

export async function saveMissingPrograms(db:Db,programs:{order_id:string;program:string}[]){
 let count=0;
 for(let i=0;i<programs.length;i+=500){
  const result=await db.from('yandex_finance_programs').upsert(programs.slice(i,i+500),{
   onConflict:'order_id',ignoreDuplicates:true,count:'exact'
  });
  if(result.error)throw result.error;
  count+=result.count??0;
 }
 return count;
}

export type DeliveryGap={orderId:string;article:string;day:string;reason:string;status:string};
export function diagnoseDeliveries(unmatched:Line[],facts:Fact[],details?:DeliveryGap[]){
 const byOrder=new Map<string,Fact[]>();
 for(const f of facts){
  const entries=byOrder.get(f.id)??[];
  entries.push(f);byOrder.set(f.id,entries);
 }
 const issues={absent:0,sku:0,status:0,date:0,other:0};
 for(const l of unmatched){
  const seen=byOrder.get(String(l.orderId));
  const match=(seen??[]).filter(f=>f.sku===l.article);
  const delivered=match.filter(f=>f.status.trim().toLowerCase()==='доставлен покупателю');
  const key=!seen?'absent':!match.length?'sku':!delivered.length?'status':!delivered.some(f=>f.dated)?'date':'other';
  issues[key]++;
  const reason={absent:'Заказ отсутствует в отчёте',sku:'Не совпал артикул',status:'Другой статус',
   date:'Нет даты или количества доставки',other:'Нужна проверка записи доставки'}[key];
  const returned=match.some(f=>/^возврат(?: |$)/iu.test(f.status.trim()));
  details?.push({orderId:String(l.orderId),article:l.article,day:l.orderDate,reason:returned?'Нет даты доставки и подтверждения полного возврата денег':reason,
    status:[...new Set(match.map(m=>m.status))].join(', ')});
 }
 return issues;
}

export function cancellationShops(facts:Fact[],business:string,requested:Set<string>){
 const shops=new Map<string,Set<string>>();
 for(const f of facts){
  if(f.business!==business||!requested.has(f.id)||!safeId(f.id)||!safeId(f.shop)||
    f.program!=='FBS'||!/^отмен[её]н$/i.test(f.status.trim()))continue;
  const group=shops.get(f.shop)??new Set<string>();
  group.add(f.id);
  shops.set(f.shop,group);
 }
 return shops;
}

// Evidence applies to one order line only. W can also contain returns.
// Do not infer a stage from a planned shipment date or a blank quantity.
type PackingOrder={order_id:string;order_date:string;article:string;quantity:number};
type ProductLink={offer_id:string;master_code:string|null};
export type PackingBasis='shipment'|'cancellation-policy';
export function packingEvidence(facts:Fact[],orders:PackingOrder[],links:ProductLink[]=[]){
 const key=(id:string,sku:string)=>JSON.stringify([String(id),sku]);
 // A renamed SKU can bridge two reports only for a one-line order.
 // Shared ENOTs never authorize matching different orders or splitting a quantity.
 const codes=new Map<string,string>();
 for(const {offer_id,master_code} of links){
  if(!master_code?.trim())continue;
  codes.set(offer_id,codes.has(offer_id)&&codes.get(offer_id)!==master_code?'':master_code);
 }
 const onlyFact=new Map<string,Fact|null>();
 const counts=new Map<string,number>();
 for(const o of orders){
  const id=String(o.order_id);
  counts.set(id,(counts.get(id)??0)+1);
 }
 const unique=new Map<string,Fact|null>();
 const shops=new Map<string,string>();
 for(const f of facts){
  const k=key(f.id,f.sku);
  onlyFact.set(f.id,onlyFact.has(f.id)?null:f);
  unique.set(k,unique.has(k)?null:f);
  const scope=f.business+'/'+f.shop+'/'+f.program;
  shops.set(f.id,shops.has(f.id)&&shops.get(f.id)!==scope?'':scope);
 }
 const seen=new Set<string>(),basis=new Map<string,PackingBasis>();
 for(const o of orders){
  const id=String(o.order_id),k=key(id,o.article);
  let f=unique.get(k);
  if(!unique.has(k)&&counts.get(id)===1){
   const candidate=onlyFact.get(id),code=codes.get(o.article);
   if(candidate&&code&&codes.get(candidate.sku)===code)f=candidate;
  }
  if(seen.has(k)){basis.delete(k);continue;}
  seen.add(k);
  if(!f||!shops.get(f.id)||f.program!=='FBS'||!safeId(f.business)||!safeId(f.shop)||!safeId(f.id)||
     f.day!==o.order_date||!Number.isSafeInteger(o.quantity)||o.quantity<=0)continue;
  // W only checks the size of this cancelled line. It never proves shipment.
  if((f.v===3||f.v===factVersion)&&f.transferred===null&&!f.dated&&f.cancelledUnits===o.quantity&&/^отмен[её]н$/i.test(f.status.trim())){
   basis.set(k,'cancellation-policy');
   continue;
  }
  if(f.transferred!==o.quantity)continue;
  if(/^(?:невыкуп(?: |$)|отгружен$)/i.test(f.status.trim())||
    (/^отмен[её]н$/i.test(f.status.trim())&&f.shipment&&validDate(f.shipment)&&f.shipment>=f.day&&
      f.shipment<=new Date(Date.now()+3*3600000).toISOString().slice(0,10)))basis.set(k,'shipment');
 }
 return (id:string,sku:string)=>basis.get(key(id,sku));
}
