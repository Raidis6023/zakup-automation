export type FinanceMetric='orders'|'buyouts'|'revenue'|'profit'|'advertising';
export type Values=Record<FinanceMetric|'marketplace'|'inbound',number|null>;
export type Report={rows:Array<Record<string,unknown>>;totals?:Record<string,number|null>;unallocated_amount?:number;ads_covered?:boolean;advertising?:{finance_total:number;partial_performance_total?:number|null};missing_days?:string[];advertisingPartial?:{total:boolean;article:boolean}};
export type FinancePoint={day:string;v:Values;composition?:Values;partialProfit?:boolean;provisional?:boolean;adUnconfirmed?:boolean};

// Derive both slices from the same gross amount. Some reports already supply
// a net marketplace residual. Subtracting advertising from that field again
// would understate fees. A credit must not turn into a second expense.
function marketplaceCosts(revenue:number|null,profit:number|null,inbound:number|null,advertising:number|null) {
 if(revenue==null||profit==null||inbound==null||advertising==null)return null;
 const gross=revenue-profit-inbound;
 return Math.max(0,Math.round((gross-Math.abs(advertising))*100)/100);
}
function ozonCampaignSpend(report:Report,rows:Report['rows'],whole:boolean):number|null{
 if(whole){
  const total=report.advertising?.partial_performance_total;
  if(total!=null&&Number.isFinite(total)&&(total!==0||report.ads_covered===true))return Math.abs(total);
  return report.ads_covered===true?0:null;
 }
 if(rows.some(row=>row.performance_ad_expense!=null))
  return rows.reduce((sum,row)=>sum+Math.abs(Number(row.performance_ad_expense??0)),0);
 return report.ads_covered===true?0:null;
}

export function amounts(d:Report,market:string,offer?:string,offers?:string[]):Values{const rows=d.rows.filter(r=>offer?(r.article??r.offer_id)===offer:offers?offers.includes(String(r.article??r.offer_id)):true),ym=market==='yandex',whole=!offer&&!offers;
 const sum=(key:string)=>rows.some(r=>r[key]==null)?null:rows.reduce((s,r)=>s+Number(r[key]),0)/(ym?100:1),qty=(key:string)=>rows.some(r=>r[key]==null)?null:rows.reduce((s,r)=>s+Number(r[key]),0);
 const revenue=sum(ym?'income':'revenue'),cogs=sum('cogs'),mayak=sum(ym?'mayak':'mayak_expense');let profit=sum(ym?'result':'estimated_result');
 if(whole)profit=ym?d.totals?.result==null?null:d.totals.result/100:profit===null?null:profit+Number(d.unallocated_amount??0);
 const ledgerAd=sum('advertising_amount');
 let advertising=ym
  ?whole&&d.totals?.advertising!=null?d.totals.advertising/100:sum('advertising')
  :whole?d.advertising?.finance_total==null?null:-d.advertising.finance_total:ledgerAd===null?null:-ledgerAd;
 if(ym&&advertising===0&&(whole?d.advertisingPartial?.total:d.advertisingPartial?.article))advertising=null;
 // The visual advertising metric uses campaign-day spend when it is available;
 // bookkeeping/P&L still uses Seller postings and never charges it twice.
 if(market==='ozon')advertising=ozonCampaignSpend(d,rows,whole)??advertising;
 const packingKey=ym?'packing':'packing_expense';
 // Legacy reports had no packing field at all. Keep their established chart
 // semantics, but do not turn an explicitly missing new packing rate into zero.
 const pack=rows.some(r=>Object.prototype.hasOwnProperty.call(r,packingKey))?sum(packingKey):0;
 const inbound=cogs===null||mayak===null||pack===null?null:cogs+mayak+pack;
 const marketplace=marketplaceCosts(revenue,profit,inbound,advertising);
 return {orders:qty(ym?'orders':'order_count'),buyouts:qty(ym?'buyouts':'buyout_units'),revenue,profit,advertising,inbound,marketplace};}

export function percentageComposition(v:Values):Record<string,number|null>{
 const keys=['marketplace','inbound','advertising','profit'] as const;
 // Unknown categories stay unknown. Draw the shares of *known* components
 // instead of hiding known spending because another accounting entry is late.
 const normalized:Record<(typeof keys)[number],number|null>={
  marketplace:v.marketplace==null?null:marketplaceCosts(v.revenue,v.profit,v.inbound,v.advertising),
  inbound:v.inbound==null?null:Math.abs(v.inbound),
  advertising:v.advertising==null?null:Math.abs(v.advertising),
  profit:v.profit==null?null:Math.max(0,v.profit),
 };
 const total=keys.reduce((sum,k)=>sum+(normalized[k]??0),0);
 return Object.fromEntries(keys.map(k=>[k,normalized[k]===null||total<=0?null:normalized[k]!/total*100]));
}
/** A partial structure is calculated only over rows with known COGS,
 * Mayak and Seller profit. Other rows are excluded, never silently assigned
 * zero costs or included in the marketplace residual. */
export function compositionAmounts(d:Report,market:string,offer?:string,offers?:string[]):{v:Values;provisional:boolean;adUnconfirmed:boolean}{
 const all=amounts(d,market,offer,offers);
 if(market!=='ozon')return {v:all,provisional:Boolean(market==='yandex'&&(offer||offers?d.advertisingPartial?.article:d.advertisingPartial?.total)),adUnconfirmed:false};
 const chosen=d.rows.filter(r=>offer?(r.article??r.offer_id)===offer:offers?offers.includes(String(r.article??r.offer_id)):true);
 // The graph presents spend by campaign day when it is available, even
 // if Seller booked the PPC accrual in another accounting period. Keep P&L
 // Seller-only; this figure is reference data and the residual provisional.
 const stats=(offer||offers?.length)
  ?chosen.some(r=>r.performance_ad_expense!=null)
    ?chosen.reduce((sum,r)=>sum+Math.abs(Number(r.performance_ad_expense??0)),0):null
  :(d.advertising as {partial_performance_total?:number|null}|undefined)?.partial_performance_total;
 const campaignSpend=stats!=null&&Number.isFinite(Number(stats))&&Number(stats)>0?Number(stats):null;
 const withCampaign=(v:Values):Values=>campaignSpend===null?v:{
  ...v,advertising:campaignSpend,
  marketplace:marketplaceCosts(v.revenue,v.profit,v.inbound,campaignSpend)
 };
 const adUnconfirmed=d.ads_covered!==true||
   (campaignSpend!==null&&Math.abs(d.advertising?.finance_total??0)<0.005);
 const incomplete=chosen.some(r=>r.estimated_result==null||r.cogs==null||r.mayak_expense==null||r.revenue==null);
 if(!incomplete)return {v:withCampaign(all),provisional:adUnconfirmed||campaignSpend!==null,adUnconfirmed};
 const known=chosen.filter(r=>r.estimated_result!=null&&r.cogs!=null&&r.mayak_expense!=null&&r.revenue!=null);
 if(!known.length)return {v:all,provisional:true,adUnconfirmed};
 const total=(field:string)=>known.reduce((sum,r)=>sum+Number(r[field]??0),0);
 const revenue=total('revenue'),profit=total('estimated_result');
 const inbound=total('cogs')+total('mayak_expense')+total('packing_expense'),advertising=-total('advertising_amount');
 return {v:withCampaign({...all,revenue,profit,inbound,advertising,
  marketplace:marketplaceCosts(revenue,profit,inbound,advertising)}),provisional:true,adUnconfirmed};
}
type WbDay = {
 day:string;
 finance_complete?:boolean;
 ad_complete?:boolean;
 booked_advertising?:number|null;
 orders_total?:number|null;
 orders_by_nm?:Record<string,number>;
 rows:Array<{nm_id:string;revenue:number;profit:number|null;buyouts:number;cogs?:number|null;mayak?:number|null}>;
};
type WbAd = {date:string;nm_id:number;spend:number};

export function wbDailyPoints(daily:readonly WbDay[], ads:readonly WbAd[], article?:string):FinancePoint[]{
 const spend = new Map<string,number>();
 for(const ad of ads){
  if((!article || String(ad.nm_id)===article)&&Number.isFinite(ad.spend))
   spend.set(ad.date,(spend.get(ad.date)??0)+ad.spend);
 }
 return daily.map(day=>{
  const rows=article?day.rows.filter(row=>row.nm_id===article):day.rows;
  const sum=(read:(row:WbDay["rows"][number])=>number|null|undefined)=>
   !day.finance_complete||rows.some(row=>read(row)==null)?null:rows.reduce((total,row)=>total+Number(read(row)),0);
  const cogs=sum(row=>row.cogs),mayak=sum(row=>row.mayak);
  const inbound=cogs===null||mayak===null?null:cogs+mayak;
  const revenue=sum(row=>row.revenue),profit=sum(row=>row.profit);
  // A product's campaign spend is known, but common booked promotion in
  // WB's invoices is not assigned to a specific article for each day.
  const booked=article?null:day.booked_advertising??null;
  const marketplace=marketplaceCosts(revenue,profit,inbound,booked);
  const v:Values={
   orders:day.orders_total==null?null:article?day.orders_by_nm?.[article]??0:day.orders_total,
   buyouts:sum(row=>row.buyouts),revenue,profit,inbound,marketplace,
   advertising:spend.get(day.day)??(day.ad_complete?0:null),
  };
  return {day:day.day,v,composition:{...v,advertising:booked},
   provisional:[profit,inbound,booked,marketplace].some(value=>value===null),adUnconfirmed:!day.ad_complete};
 });
}

export function dailyChanges(reports:Array<{day:string;report:Report}>,market:string,offer?:string,offers?:string[]):FinancePoint[]{
 return reports.map(({day,report})=>{
  const cur=amounts(report,market,offer,offers);
  const comp=compositionAmounts(report,market,offer,offers);
  const invalid=Boolean(report.missing_days?.length);
  const mask=(values:Values)=>Object.fromEntries(Object.keys(values).map(k=>{
   const key=k as keyof Values;return [key,invalid?null:values[key]];
  })) as Values;
  const metrics=mask(cur);
  const partialProfit=market==='ozon'&&!invalid&&!offer&&!offers&&metrics.profit==null&&
    report.rows.some(row=>row.estimated_result!=null)&&report.unallocated_amount!=null;
  if(partialProfit){
    // Include each common adjustment once, even for PPC moved to an unpriced kit.
    metrics.profit=report.rows.reduce((cents,row)=>cents+
      Math.round(Number(row.estimated_result??row.allocated_seller_ppc??0)*100),
      Math.round(Number(report.unallocated_amount)*100))/100;
  }
  if(invalid&&market==='ozon'){
   const rows=report.rows.filter(row=>offer?row.offer_id===offer:offers?.includes(String(row.offer_id)));
   metrics.advertising=ozonCampaignSpend(report,rows,!offer&&!offers);
  }
  return {day,v:metrics,composition:mask(comp.v),...(partialProfit?{partialProfit:true}:{}),
   provisional:comp.provisional||invalid,adUnconfirmed:comp.adUnconfirmed};
 });
}

