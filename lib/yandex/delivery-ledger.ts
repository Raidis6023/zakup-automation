import {validDate,type Line} from './finance';

export const isDelivery=(l:Line)=>l.source==='income'&&l.status.trim().toLowerCase()==='доставлен покупателю';
const key=(l:Line)=>JSON.stringify([String(l.orderId),l.article]);
export function deliveryRows(lines:Line[]){
 const valid=new Map<string,Line>();
 for(const l of lines){
  if(!isDelivery(l))continue;
  if(!l.orderId||!l.article||!l.deliveryDate||!validDate(l.deliveryDate)||!validDate(l.orderDate)||
     l.deliveryDate<l.orderDate||!Number.isSafeInteger(l.deliveredUnits)||!l.deliveredUnits||l.deliveredUnits<0||
     !Number.isSafeInteger(l.price)||l.price<0)throw Error('Не подтверждены дата, количество или цена доставки, строка '+l.row);
  const old=valid.get(key(l));
  if(old){
   if(old.deliveryDate!==l.deliveryDate||old.price!==l.price||old.orderDate!==l.orderDate||old.deliveredUnits!==l.deliveredUnits)
    throw Error('Противоречивые строки доставки Яндекса');
   continue;
  }
  valid.set(key(l),l);
 }
 return [...valid.values()];
}

// The raw order date remains available in the input ledger. Only the
// financial projection moves the delivered units and their purchase cost.
export function projectDeliveries(lines:Line[],proof:Line[],from:string,to:string){
 const delivered=deliveryRows(proof);
 const known=new Set(delivered.map(key));
 const returned=new Set(lines.filter(l=>l.source==='income'&&/^возврат(?: |$)/iu.test(l.status.trim())).map(key));
 const unmatched:Line[]=[];
 const rows=lines.filter(l=>{
  if(!isDelivery(l))return true;
  if(known.has(key(l)))return false;
  if(l.orderDate>=from&&l.orderDate<=to)unmatched.push(l);
  return true;
 });
 for(const l of delivered){
  const day=l.deliveryDate!;
  // The delivered line may already exclude returned units. In the order
  // report V is the transferred quantity, W the quantity of this status.
  const excludedUnits=l.excludedUnits??(returned.has(key(l))?Math.max(0,(l.quantity??0)-l.deliveredUnits!):0);
  if(day>=from&&day<=to)rows.push({...l,orderDate:day,quantity:l.deliveredUnits!,excludedUnits,amount:l.price*l.deliveredUnits!});
 }
 return {rows,legacy:unmatched.length,delivered,unmatched};
}
