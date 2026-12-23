import {netDeliveredEntries,validDate,type ConfirmedReturn,type Line} from './finance';

export const isDelivery=(l:Line)=>l.source==='income'&&l.status.trim().toLowerCase()==='доставлен покупателю';
const key=(l:Line)=>JSON.stringify([String(l.orderId),l.article]);
// W on a return is the returned quantity. Only an explicit delivery date
// and the whole transferred quantity can prove the original delivery.
export function reportDeliveries(lines:Line[]){
 const direct=new Set(lines.filter(isDelivery).map(key));
 const candidates=new Map<string,Line|null>();
 for(const l of lines){
  if(l.source!=='income'||!/^возврат(?: |$)/iu.test(l.status.trim())||direct.has(key(l)))continue;
  const eligible=l.status.trim().toLowerCase()==='возврат оформлен'&&
   !!l.deliveryDate&&validDate(l.deliveryDate)&&validDate(l.orderDate)&&l.deliveryDate>=l.orderDate&&
   l.quantity===l.deliveredUnits&&Number.isSafeInteger(l.quantity)&&l.quantity!>0&&l.price>0;
  candidates.set(key(l),eligible&&!candidates.has(key(l))?l:null);
 }
 const proof=lines.filter(l=>isDelivery(l)&&l.deliveryDate&&l.deliveredUnits);
 for(const l of candidates.values())if(l)proof.push({...l,status:'Доставлен покупателю'});
 return deliveryRows(proof);
}

// The money can be reconciled even when the original delivery day is
// unknown. Keep the raw row and let netDeliveredEntries deduct it once.
export function reconcileRefunds(projection:ReturnType<typeof projectDeliveries>,refunds:ConfirmedReturn[]){
 const net=netDeliveredEntries(projection.unmatched,refunds);
 const settled=new Set(net.filter(r=>r.quantity>0&&r.netQuantity===0&&r.excluded===0)
  .map(r=>JSON.stringify([String(r.orderId),r.article])));
 const reconciled=projection.unmatched.filter(l=>settled.has(key(l)));
 projection.unmatched=projection.unmatched.filter(l=>!settled.has(key(l)));
 projection.legacy=projection.unmatched.length;
 return reconciled;
}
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
