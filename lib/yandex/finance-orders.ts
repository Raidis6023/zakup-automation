import {validDate} from './finance';
import type {OrderQuantity} from './finance-profit';
type Money={value:number;currencyId:string};
type Item={id:number;offerId:string;offerName:string;count:number;prices?:{payment?:Money|null;subsidy?:Money|null;cashback?:Money|null};itemStatuses?:Array<{status:string;count:number}>|null};
function realizationTotal(i:Item):number|null{
 if(!i.prices?.payment)return null;let total=0;
 for(const part of [i.prices.payment,i.prices.cashback,i.prices.subsidy]){
  if(!part)continue;if(!['RUR','RUB'].includes(part.currencyId)||!Number.isFinite(part.value)||part.value<0)return null;
  total+=Math.round(part.value*100);
 }return total;
}
export function orderQuantities(payload:unknown):OrderQuantity[]{
 if(!payload||typeof payload!=='object'||!Array.isArray((payload as {orders?:unknown}).orders))throw new Error('ЯМ не вернул список заказов');
 const out:OrderQuantity[]=[];
 for(const o of (payload as {orders:Array<{orderId:number;creationDate:string;status:string;fake?:boolean;items:Item[]}>}).orders){
  if(o.fake)continue;const day=String(o.creationDate).slice(0,10);if(!validDate(day)||!o.orderId||!Array.isArray(o.items))throw new Error('Некорректная запись заказа');
  for(const i of o.items){if(i.id==null||!i.offerId||!Number.isInteger(i.count)||i.count<0)throw new Error('Некорректное количество в заказе '+o.orderId);
   if(i.itemStatuses?.some(s=>!Number.isInteger(s.count)||s.count<0)||i.itemStatuses&&i.itemStatuses.reduce((s,x)=>s+x.count,0)>i.count)throw new Error('Некорректные статусы товара '+o.orderId);
   const transit=['DELIVERY','PICKUP'].includes(o.status)?(i.itemStatuses?.length?i.itemStatuses.filter(s=>s.status==='SHIPPED').reduce((s,x)=>s+x.count,0):i.count):0;
   out.push({order_id:String(o.orderId),item_id:String(i.id),article:i.offerId,name:i.offerName??'',order_date:day,quantity:i.count,status:o.status,in_transit_quantity:transit,realization_total_cents:realizationTotal(i)});
  }
 }return out;
}

type Db=ReturnType<typeof import('../supabase/admin').createAdminClient>;
type Program='FBY'|'FBS'|'EXPRESS'|'DBS'|'LAAS';
const programs=new Set<string>(['FBY','FBS','EXPRESS','DBS','LAAS']);

export function confirmedPrograms(payload:unknown,requested:Set<string>){
 const found=new Map<string,Program>();
 const orders=(payload as {orders?:unknown})?.orders;
 if(!Array.isArray(orders))throw Error('ЯМ не вернул список заказов');
 for(const row of orders){
  const id=String(row?.orderId),program=row?.programType;
  if(!requested.has(id)||row.fake||!programs.has(program))continue;
  if(found.has(id)&&found.get(id)!==program)throw Error('ЯМ передал разные схемы одного заказа');
  found.set(id,program);
 }
 return Array.from(found,([order_id,program])=>({order_id,program}));
}

export async function savePrograms(db:Db,payload:unknown,requested:Set<string>){
 const rows=confirmedPrograms(payload,requested);
 if(rows.length){
  const {error}=await db.from('yandex_finance_programs').upsert(rows,{onConflict:'order_id',ignoreDuplicates:true});
  if(error)throw error;
 }
 return rows;
}

export type Model='fby'|'fbs'|'unknown'|'other';
export function orderModel(program:string|undefined,warehouse:string|null):Model{
 if(program)return program==='FBY'?'fby':program==='FBS'?'fbs':'other';
 return /яндекс.?маркет/i.test(warehouse??'')?'fby':/продавц/i.test(warehouse??'')?'fbs':'unknown';
}

export async function loadPrograms(db:Db,ids:string[]){
 const map=new Map<string,string>();
 for(let i=0;i<ids.length;i+=150){
  const {data,error}=await db.from('yandex_finance_programs').select('order_id,program').in('order_id',ids.slice(i,i+150));
  if(error)throw error;
  for(const item of data??[])map.set(String(item.order_id),item.program);
 }
 return map;
}
