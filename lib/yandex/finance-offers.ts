import type {Listing,OrderQuantity} from './finance-profit';
import type {Line} from './finance';
import {isDelivery} from './delivery-ledger';

export type Offer=Listing & {
 market_sku?:string|null;first_seen_at?:string|null;last_seen_at?:string|null;is_active?:boolean;
};
const stamp=(date:string|null|undefined)=>Date.parse(date??'')||0;

// A market SKU can be replaced and an ENOT can have several live listings.
// Use a single successor only when the old listing left the catalogue or
// the same order position provides independent evidence of a rename.
export function financeOffers(offers:Offer[],lines:Line[],orders:OrderQuantity[],proof:Line[]){
 const catalog=new Map(offers.map(o=>[o.offer_id,o]));
 const groups=new Map<string,Offer[]>();
 for(const offer of offers){
  if(!offer.master_code)continue;
  const group=groups.get(offer.master_code)??[];
  group.push(offer);groups.set(offer.master_code,group);
 }
 const aliases=new Map<string,string>();
 for(const group of groups.values()){
  if(group.length<2)continue;
  const active=group.filter(o=>o.is_active===true);
  const last=Math.max(...active.map(o=>stamp(o.last_seen_at)));
  const latest=active.filter(o=>stamp(o.last_seen_at)===last);
  for(const old of group){
   if(latest.includes(old))continue;
   const sameSku=latest.filter(o=>old.market_sku&&o.market_sku===old.market_sku);
   const target=sameSku.length===1?sameSku[0]:latest.length===1?latest[0]:null;
   if(!target||!last)continue;
   const retired=stamp(old.last_seen_at);
   if((retired&&retired<last&&(sameSku.length===1||retired<stamp(target.first_seen_at)))||
     (old.is_active===false&&sameSku.length===1))aliases.set(old.offer_id,target.offer_id);
  }
 }

 // Evidence is limited to orders present in this slice. Never join on text,
 // a price or a date alone. A split order can contain several different SKUs.
 const position=(id:string,article:string)=>{
  const code=catalog.get(article)?.master_code;
  return code&&id?JSON.stringify([String(id),code]):null;
 };
 const observed=new Map<string,Line|null>();
 for(const d of proof){
  const key=position(d.orderId,d.article);
  if(key)observed.set(key,observed.has(key)?null:d);
 }
 const candidates=new Map<string,Set<string>>();
 for(const l of lines){
  if(!isDelivery(l))continue;
  const key=position(l.orderId,l.article);
  const d=key&&observed.get(key);
  if(!d||d.orderDate!==l.orderDate||d.price!==l.price||!l.quantity||
     (d.quantity!==l.quantity&&d.deliveredUnits!==l.quantity))continue;
  const target=catalog.get(d.article)!;
  const old=catalog.get(l.article)!;
  if(target.is_active===false||stamp(target.last_seen_at)<stamp(old.last_seen_at))continue;
  const set=candidates.get(l.article)??new Set<string>();
  set.add(d.article);candidates.set(l.article,set);
 }
 for(const [article,set] of candidates){
  const [target]=set;
  if(set.size===1&&article!==target&&!aliases.has(target)&&!candidates.get(target)?.has(article))
   aliases.set(article,target);
 }
 // A historical card can still be active after a rename. For a unique
 // standardized listing require the same ENOT and a complete model token.
 // A suffix denotes a different model; never match a partial code.
 for(const group of groups.values()){
  const named=group.filter(o=>/(?:^|\s)арт\.\s+\S+/iu.test(o.offer_id));
  if(named.length!==1)continue;
  const target=named[0].offer_id;
  const model=target.match(/(?:^|\s)арт\.\s+([^,\s]+)/iu)?.[1];
  if(!model||model.length<4||!/[0-9]/.test(model))continue;
  for(const old of group){
   const code=old.offer_id;
   if(code===target||!code.split(/[\s,;()]+/).includes(model))continue;
   aliases.delete(target);
   aliases.set(code,target);
  }
 }
 // Two actual order items sold together are not two versions of one item.
 const coexisting=new Map<string,Set<string>>();
 for(const o of orders){
  const key=position(o.order_id,o.article);
  if(!key)continue;
  const set=coexisting.get(key)??new Set<string>();
  set.add(o.article);coexisting.set(key,set);
 }
 for(const set of coexisting.values())if(set.size>1){
  const names=[...set].map(a=>aliases.get(a)??a);
  for(const a of set)if(names.filter(n=>n===(aliases.get(a)??a)).length>1)aliases.delete(a);
 }
 // Collapse successive renames. Refuse an inconsistent cycle.
 const resolved=new Map<string,string>();
 for(const article of aliases.keys()){
  let target=article;
  const seen=new Set<string>();
  while(aliases.has(target)&&!seen.has(target)){
   seen.add(target);
   target=aliases.get(target)!;
  }
  if(!seen.has(target))resolved.set(article,target);
 }
 const current=(article:string)=>resolved.get(article)??article;
 const canonical=<T extends {article:string}>(row:T):T=>{
  const article=current(row.article);
  return article===row.article?row:{...row,article};
 };
 return {current,canonical};
}
