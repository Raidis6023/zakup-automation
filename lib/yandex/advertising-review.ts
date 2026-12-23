import {validDate,yandexCommonAdvertisingSheets,type Line} from './finance';
import type {createAdminClient} from '../supabase/admin';

export type AdBasis='service'|'order';
const sales='Буст продаж, оплата за продажи';
const shows='Буст продаж, оплата за показы';
export const isAd=(l:Line)=>l.source==='expense'&&(l.sheet===sales||yandexCommonAdvertisingSheets.some(k=>k===l.sheet));

// Only project the attribution date for calculation. Keep the source order,
// dates, amount and the raw financial lines unchanged for drill-down.
export function attributeAdvertising(lines:Line[],basis:AdBasis){
 return basis==='order'?lines:lines.map(l=>isAd(l)&&l.orderId?{...l,orderDate:l.serviceDate}:l);
}
type Campaign={day:string;kind:'sales'|'shows';cost:number};
export async function campaignAmounts(db:ReturnType<typeof createAdminClient>,from:string,to:string):Promise<Campaign[]>{
 try{
  const q=await db.from('app_audit_events').select('details')
   .eq('action','promotion_reconciliation').eq('object_id','/api/agents/yandex-finance-campaigns-cron')
   .gte('details->>report_day',from).lte('details->>report_day',to)
   .order('created_at',{ascending:false}).limit(1000).abortSignal(AbortSignal.timeout(3000));
  if(q.error)return [];
  const result:Campaign[]=[],seen=new Set<string>();
  for(const item of q.data??[]){
   const r=item.details;
   if(!r||typeof r.report_day!=='string'||!validDate(r.report_day)||!['shows','sales'].includes(r.report_kind))continue;
   const id=r.report_day+r.report_kind;
   if(seen.has(id))continue;
   seen.add(id);
   const v=r.report_kind==='shows'?r.actual:r.known_offer_estimate;
   if(typeof v==='number'&&Number.isFinite(v))result.push({day:r.report_day,kind:r.report_kind,cost:Math.round(v*100)});
  }
  return result;
 }catch{return [];}
}
export function advertisingReview(lines:Line[],from:string,to:string,basis:AdBasis,campaigns:Campaign[]){
 const groups=new Map<string,Line[]>(),reasons=new Map<string,{sheet:string;reason:string;count:number;amount:number}>();
 let service=0,order=0;
 for(const row of lines){
  if(!isAd(row)||!validDate(row.serviceDate)||row.serviceDate<from||row.serviceDate>to)continue;
  const key=row.serviceDate+'|'+row.sheet;
  const items=groups.get(key)??[];items.push(row);groups.set(key,items);
  service+=row.amount;
  if(!row.orderId||validDate(row.orderDate)&&row.orderDate>=from&&row.orderDate<=to){order+=row.amount;continue;}
  const reason=!validDate(row.orderDate)?'Дата заказа неизвестна':row.orderDate<from?'Заказ создан до начала периода':'Заказ создан после периода';
  const id=reason+row.sheet;
  const skip=reasons.get(id)??{sheet:row.sheet,reason,count:0,amount:0};
  skip.count++;skip.amount+=row.amount;reasons.set(id,skip);
 }
 const costs=new Map(campaigns.map(c=>[c.day+'|'+(c.kind==='sales'?sales:shows),c.cost]));
 const keys=[...new Set([...groups.keys(),...costs.keys()])].sort().reverse();
 const days=keys.map(key=>{
  const [day,sheet]=key.split('|'),rows=groups.get(key)??[];
  const sum=(field:'amount'|'adGross'|'adPoints'|'adBonuses'|'adJointDiscount')=>rows.length&&rows.every(r=>Number.isSafeInteger(r[field]))
   ?rows.reduce((n,r)=>n+r[field]!,0):null;
  const amount=sum('amount'),gross=sum('adGross');
  const campaign=costs.get(key)??null;
  // Campaign cost and booked cost are two views, never additive.
  const difference=campaign===null||amount===null?null:campaign-amount;
  const balanced=(r:Line)=>r.adGross===r.amount+(r.adPoints??0)+(r.adBonuses??0)+(r.adJointDiscount??0);
  const known=(field:'adPoints'|'adBonuses'|'adJointDiscount')=>
   rows.some(r=>r[field]!=null)&&rows.every(r=>Number.isSafeInteger(r[field])||balanced(r))
    ?rows.reduce((s,r)=>s+(r[field]??0),0):null;
  const joint=known('adJointDiscount'),points=known('adPoints'),bonuses=known('adBonuses');
  // The same campaign can pay for banners too. Never infer a discount
  // from the difference or add a second expense to the financial ledger.
  const discounts=(points??0)+(bonuses??0)+(joint??0);
  const beforeBanners=difference===null?null:difference-discounts;
  let banners:number|null=null;
  if(sheet===shows&&beforeBanners!==null&&beforeBanners>0&&rows.length&&
     rows.every(r=>r.adScope&&balanced(r))){
   const scopes=new Set(rows.map(r=>r.adScope));
   const linked=(groups.get(day+'|Товарные баннеры')??[]).filter(r=>r.adScope&&scopes.has(r.adScope));
   const paid=linked.reduce((s,r)=>s+(r.adGross??0),0);
   if(linked.every(balanced)&&
      paid===beforeBanners)banners=paid;
  }
  const residual=beforeBanners===null?null:beforeBanners-(banners??0);
  return {day,sheet,amount,gross,points,bonuses,joint,banners,campaign,difference,residual};
 });
 return {basis,service,order,reasons:[...reasons.values()],days};
}
