import {safeId} from './cancellation-stage';
import {validDate,type Line} from './finance';
import {isDelivery} from './delivery-ledger';

type Db=ReturnType<typeof import('../supabase/admin').createAdminClient>;
export type Fact={id:string;sku:string;day:string;shop:string;business:string;program:string;status:string;dated:boolean};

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
  facts.push({id:l.orderId,sku:l.article,day:l.orderDate,shop,business,program,status:l.status,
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

export function diagnoseDeliveries(unmatched:Line[],facts:Fact[]){
 const byOrder=new Map<string,Fact[]>();
 for(const f of facts){
  const entries=byOrder.get(f.id)??[];
  entries.push(f);byOrder.set(f.id,entries);
 }
 const issues={absent:0,sku:0,status:0,date:0,other:0};
 for(const l of unmatched){
  const seen=byOrder.get(l.orderId);
  if(!seen){issues.absent++;continue;}
  const match=seen.filter(f=>f.sku===l.article);
  if(!match.length){issues.sku++;continue;}
  const delivered=match.filter(f=>f.status.trim().toLowerCase()==='доставлен покупателю');
  if(!delivered.length)issues.status++;
  else if(!delivered.some(f=>f.dated))issues.date++;
  else issues.other++;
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
