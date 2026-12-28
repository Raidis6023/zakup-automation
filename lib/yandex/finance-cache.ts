import {financeSchemes} from './finance-schemes';
import {financeOffers,type Offer} from './finance-offers';
import {projectDeliveries,reconcileRefunds} from './delivery-ledger';
import {supplementRefunds} from './return-check';
import {loadPrograms,orderModel,type Model} from './finance-orders';
import {packingEvidence,diagnoseDeliveries,type DeliveryGap,type Fact} from './report-evidence';
import {cancellationStatus,genericCancellation,stages,type Observation} from './cancellation-stage';
import {enotLinks,enotPrices,mergeEnotPrices} from '../enot-finance';
import {isAd,attributeAdvertising,advertisingReview,campaignAmounts,type AdBasis} from './advertising-review';
import {createAdminClient} from '../supabase/admin';
import {rules,yandexAdsMayBeMissing,type Line,type ConfirmedReturn} from './finance';
import {financialReport,dailyProfitLedger,type Rate,type OrderQuantity} from './finance-profit';
export type FbyDemandEntry = {day:string; article:string; enot:string; units:number};
export async function readFinance(from:string,to:string,scheme?:'fbo'|'fbs',adBasis:AdBasis='service',includeSchemes=false,
 collectFby?:(row:FbyDemandEntry)=>void){
 const db=createAdminClient();
 const {data:latestReport,error}=await db.from('yandex_finance_reports').select('id,date_from,date_to,status,line_count,completed_at,order_units_complete,error')
  .eq('status','ready').lte('date_from',from).gte('date_to',to).order('created_at',{ascending:false}).limit(1).maybeSingle();
 if(error)throw error;
 let report=latestReport;
 const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
 if(days<1||days>366)return null;
 const publications=()=>db.from('yandex_finance_daily_snapshots')
  .select('snapshot_day,line_count,order_count,captured_at,source_report_id')
  .gte('snapshot_day',from).lte('snapshot_day',to).order('snapshot_day');
 const {data:snapshots,error:snapshotError}=await publications();
 if(snapshotError)throw snapshotError;
 // Never mix a legacy export with published daily versions.
 if(snapshots?.length===days)report=null;
 const lines:Line[]=[],orders:OrderQuantity[]=[];
 if(report){
  for(let offset=0;offset<report.line_count;offset+=1000){
   const {data,error}=await db.from('yandex_finance_lines').select('payload').eq('report_id',report.id).order('line_index').range(offset,offset+999);
   if(error)throw error;lines.push(...(data??[]).map(x=>x.payload as Line));
  }
  if(lines.length!==report.line_count)throw new Error('Кэш финансов ЯМ неполный');
  if(report.order_units_complete)for(let offset=0;;offset+=1000){
   const {data,error}=await db.from('yandex_finance_order_quantities').select('order_id,item_id,article,name,order_date,quantity,status,in_transit_quantity,realization_total_cents')
   .eq('report_id',report.id).order('order_id').order('item_id').range(offset,offset+999);
   if(error)throw error;orders.push(...data as OrderQuantity[]);if(data.length<1000)break;
  }
 }else{
  if((snapshots??[]).length!==days)return null;
  for(let i=0;i<days;i++){
   const day=new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10);
   const snapshot=snapshots![i];if(snapshot.snapshot_day!==day)return null;
   const lengthBefore=lines.length,ordersBefore=orders.length;
   for(let offset=0;offset<snapshot.line_count;offset+=1000){
    const {data,error}=await db.from('yandex_finance_daily_lines').select('payload,source_report_id')
     .eq('snapshot_day',day).order('line_index').range(offset,offset+999);
    if(error)throw error;lines.push(...(data??[]).map(x=>({
     ...x.payload,__carriedForward:x.source_report_id!==snapshot.source_report_id
    } as Line)));
   }
   if(lines.length-lengthBefore!==snapshot.line_count)throw Error('Неполные дневные строки ЯМ '+day);
   for(let offset=0;offset<snapshot.order_count;offset+=1000){
    const {data,error}=await db.from('yandex_finance_daily_orders')
    .select('order_id,item_id,article,name,quantity,status,in_transit_quantity,realization_total_cents')
    .eq('snapshot_day',day).order('order_id').order('item_id').range(offset,offset+999);
    if(error)throw error;orders.push(...(data??[]).map(x=>({...x,order_date:day} as OrderQuantity)));
   }
   if(orders.length-ordersBefore!==snapshot.order_count)throw Error('Неполные дневные заказы ЯМ '+day);
  }
  const end=await publications();
  if(end.error)throw end.error;
  if(JSON.stringify(end.data)!==JSON.stringify(snapshots))
   throw Error('Во время чтения обновились дневные отчёты ЯМ. Повторите расчёт.');
  const origins=[...new Set(snapshots!.map(s=>s.source_report_id))];
  const warnings=new Set<string>();
  for(let i=0;i<origins.length;i+=80){
   const ids=origins.slice(i,i+80);
   const sources=await db.from('yandex_finance_reports').select('id,error').in('id',ids);
   if(sources.error)throw sources.error;
   if(sources.data?.length!==ids.length)warnings.add('Часть исходных отчётов ЯМ недоступна');
   for(const row of sources.data??[])if(row.error)warnings.add(row.error);
  }
  const warningFromReady=[...warnings].join('\n')||null;
  report={id:'daily-history',date_from:from,date_to:to,status:'ready',line_count:lines.length,completed_at:snapshots![snapshots!.length-1].captured_at,order_units_complete:true,error:warningFromReady};
 }
 if(!report)return null;
 // Read the latest confirmed delivery once, including orders opened before
 // this period. Exclude the original posting from its creation day.
 const proof=await db.rpc('panda_ym_delivery_slice',{p_from:from,p_to:to});
 if(proof.error)throw proof.error;
 let rates:Rate[]=[];for(let offset=0;;offset+=1000){const {data,error}=await db.from('yandex_finance_rates').select('master_code,valid_from,cost_cents,mayak_cents,version').order('master_code').order('valid_from').range(offset,offset+999);if(error)throw error;rates.push(...data as Rate[]);if(data.length<1000)break;}
 for(let offset=0;;offset+=1000){const {data,error}=await db.from('yandex_finance_article_rates').select('article,valid_from,cost_cents,mayak_cents,version').order('article').order('valid_from').range(offset,offset+999);if(error)throw error;rates.push(...data.map(r=>({...r,master_code:null})));if(data.length<1000)break;}
 const listings:Offer[]=[];for(let offset=0;;offset+=1000){const {data,error}=await db.from('yandex_products').select('offer_id,master_code,raw_data,market_sku,first_seen_at,last_seen_at,is_active').order('id').range(offset,offset+999);if(error)throw error;listings.push(...data.map(x=>({offer_id:x.offer_id,master_code:x.master_code,market_sku:x.market_sku,first_seen_at:x.first_seen_at,last_seen_at:x.last_seen_at,is_active:x.is_active,name:x.raw_data?.offer?.name??null})));if(data.length<1000)break;}
 const [costs,freight,aliases]=await Promise.all([enotPrices(db,'ozon_finance_costs'),enotPrices(db,'ozon_finance_mayak'),enotLinks(db,'ym')]);
 rates=mergeEnotPrices(rates,costs.data,freight.data);
 const byOffer=new Map(listings.map(row=>[row.offer_id,row]));
 for(const alias of aliases){
  const match=byOffer.get(alias.item);
  if(match){
   match.master_code ||= alias.master_code;
   if(alias.hidden)match.is_active=false;
  }
  else listings.push({offer_id:alias.item,master_code:alias.master_code,name:alias.article});
 }
 const {canonical,current}=financeOffers(listings,lines,orders,proof.data as Line[]);
 const delivery=projectDeliveries(lines.map(canonical),(proof.data as Line[]).map(canonical),from,to);
 for(let i=0;i<orders.length;i++)orders[i]=canonical(orders[i]);
 lines.length=0;
 for(const row of delivery.rows)lines.push(row);
 const received=new Map(delivery.delivered.map(d=>[JSON.stringify([String(d.orderId),d.article]),d.deliveredUnits!]));
 for(const o of orders){
  const key=JSON.stringify([String(o.order_id),o.article]);
  const qty=received.get(key)??0;
  if(!qty)continue;
  const open=o.in_transit_quantity??(['DELIVERY','PICKUP'].includes(o.status)?o.quantity:0);
  o.in_transit_quantity=Math.min(open,Math.max(0,o.quantity-qty));
  received.set(key,Math.max(0,qty-o.quantity));
 }
 // The business report covers more stores than the operational feed.
 // Prefer the order's own program even if there is no warehouse record.
 const modelIds=[...new Set([...orders.map(o=>String(o.order_id)),...(scheme||includeSchemes?lines.map(l=>l.orderId).filter(Boolean):[])])];
 const verified=await loadPrograms(db,modelIds);
 const models=new Map<string,Model>();
 const fallback=modelIds.filter(id=>!verified.has(id));
 for(const [id,program] of verified)models.set(id,orderModel(program,null));
 for(let i=0;i<fallback.length;i+=150){
  const r=await db.from('yandex_order_items').select('order_id,warehouse_name').in('order_id',fallback.slice(i,i+150));
  if(r.error)throw r.error;
  for(const item of r.data??[]){
   const id=String(item.order_id),mode=orderModel(undefined,item.warehouse_name);
   const old=models.get(id);
   models.set(id,old&&old!==mode?'unknown':mode);
  }
 }
 if(scheme){
  const matches=(id:string)=>models.get(String(id))===(scheme==='fbo'?'fby':'fbs');
  const selected=lines.filter(l=>l.orderId&&matches(l.orderId));lines.length=0;lines.push(...selected);
  const own=orders.filter(o=>matches(o.order_id));orders.length=0;orders.push(...own);
 }
 const managers=await db.from('yandex_finance_managers').select('master_key,manager_name');if(managers.error)throw managers.error;const managerByKey=new Map(managers.data.map(x=>[x.master_key,x.manager_name]));

 // Only confirmed money refunds for returned merchandise. Each must match
 // an existing delivered order/article before the financial result changes.
 const verifiedReturns:ConfirmedReturn[]=[];
 for(let offset=0;;offset+=1000){
  const refunds=await db.from('yandex_returns').select('return_id').eq('return_type','RETURN').eq('refund_status','REFUNDED')
   .order('return_id').range(offset,offset+999);
  if(refunds.error)throw refunds.error;
  const ids=refunds.data.map(x=>x.return_id);
  for(let start=0;start<ids.length;start+=150){
   for(let page=0;;page+=1000){
    const found=await db.from('yandex_return_items').select('return_id,order_id,shop_sku,quantity').in('return_id',ids.slice(start,start+150))
     .order('return_id').order('order_id').order('shop_sku').range(page,page+999);
    if(found.error)throw found.error;
    for(const r of found.data)verifiedReturns.push({return_id:r.return_id,order_id:r.order_id,article:current(r.shop_sku),quantity:r.quantity});
    if(found.data.length<1000)break;
   }
  }
  if(ids.length<1000)break;
 }
 const orderIds=[...new Set(orders.map(o=>String(o.order_id)))];
 // Preserve the detailed cancellation stage from operational orders. The
 // financial order sheet usually collapses every cancellation into CANCELLED,
 // losing the distinction between pre-packaging and in-delivery returns.
 const orderStatus=new Map<string,string>();
 const evidence=new Map<string,Observation[]>();
 for(let i=0;i<orderIds.length;i+=150){
  const fbs=orderIds.slice(i,i+150).filter(id=>!models.has(id)||['fbs','unknown'].includes(models.get(id)!));
  if(!fbs.length)continue;
  const saved=await db.from('ym_cancellation_evidence').select('order_id,business_id,campaign_id,stage').in('order_id',fbs);
  if(saved.error)throw saved.error;
  for(const row of saved.data??[])evidence.set(row.order_id,[...evidence.get(row.order_id)??[],row]);
  const lookup=await db.from('yandex_orders').select('order_id,status')
   .in('order_id',fbs);
  if(lookup.error)throw lookup.error;
  for(const item of lookup.data??[])orderStatus.set(String(item.order_id),String(item.status??''));
 }
 const deliveryGaps:DeliveryGap[]=[];
 let deliveryIssues;
 const position=(id:string,sku:string)=>JSON.stringify([String(id),sku]);
 const split=new Map(delivery.delivered.filter(d=>(d.quantity??0)>d.deliveredUnits!&&!d.excludedUnits)
   .map(d=>[position(d.orderId,d.article),d]));
 const needsFacts=orders.some(o=>models.get(String(o.order_id))==='fbs'&&
  (genericCancellation(o.status)||genericCancellation(orderStatus.get(String(o.order_id))??'')));
 let facts:Fact[]=[];
 if(needsFacts||delivery.delivered.length||delivery.legacy){
  const start=delivery.delivered.reduce((day,d)=>d.orderDate<day?d.orderDate:day,from);
  const saved=await db.rpc('panda_ym_order_facts',{p_from:start,p_to:to});
  if(saved.error)throw saved.error;
  facts=(saved.data as Fact[]).map(f=>({...f,sku:current(f.sku)}));
  supplementRefunds(verifiedReturns,facts,current);
  const settled=reconcileRefunds(delivery,verifiedReturns);
  for(const l of settled)deliveryGaps.push({orderId:String(l.orderId),article:l.article,day:l.orderDate,
   reason:'Полный возврат. Выручка и себестоимость обнулены. Дата доставки не подтверждена.',
   status:'Возврат денег подтверждён'});
  if(split.size){
   const returns=new Set(facts.filter(f=>/^возврат(?: |$)/i.test(f.status.trim())).map(f=>position(f.id,f.sku)));
   for(const l of lines){
    if(l.source!=='income'||!l.deliveryDate||!l.deliveredUnits)continue;
    const key=position(l.orderId,l.article),d=split.get(key);
    if(d&&returns.has(key))l.excludedUnits=d.quantity!-d.deliveredUnits!;
   }
  }
  if(!scheme&&delivery.legacy)deliveryIssues=diagnoseDeliveries(delivery.unmatched,facts,deliveryGaps);
 }
 const packing=packingEvidence(facts,orders,[...listings,...aliases.map(a=>({offer_id:a.item,master_code:a.master_code}))]);
 for(const o of orders){
  o.fulfillment=models.get(String(o.order_id))??'unknown';
  if(o.fulfillment==='fbs'||o.fulfillment==='unknown'){
   const id=String(o.order_id);
   o.fbsStatus=cancellationStatus(o.status,orderStatus.get(id),evidence.get(id)??[]);
   if(o.fulfillment==='fbs'){
    if(genericCancellation(o.fbsStatus)&&!evidence.has(id)&&!stages.has(o.status)&&
      !stages.has(orderStatus.get(id)??'')){
     const basis=packing(id,o.article);
     if(basis==='shipment'||(basis==='cancellation-policy'&&
        [o.status,orderStatus.get(id)].every(s=>!s||genericCancellation(s)||s==='UNKNOWN')))o.packingBasis=basis;
    }
    o.status=o.fbsStatus;
   }
  }
 }
 // Recognize marketplace services once on the billing day, even when
 // the related order predates the report. Preserve the original for audit.
 const projected=attributeAdvertising(lines,adBasis).map(l=>
  l.source==='expense'&&l.orderId&&l.serviceDate&&
  (adBasis==='service'||!isAd(l))?{...l,orderDate:l.serviceDate}:l);
 const adReview=advertisingReview(lines,from,to,adBasis,scheme?[]:await campaignAmounts(db,from,to));
 const result=financialReport(projected,from,to,rates,listings,orders,report.order_units_complete,verifiedReturns);
 const advertisingPartial={total:yandexAdsMayBeMissing(report.error,!scheme),article:yandexAdsMayBeMissing(report.error,false)};
 const ledger=dailyProfitLedger();
 const daily=Array.from({length:Math.round((Date.parse(to)-Date.parse(from))/86400000)+1},(_,index)=>{
  const day=new Date(Date.parse(from)+index*86400000).toISOString().slice(0,10);
  // Daily totals must use the same selected source rows as the whole-period calculation.
  // Order-linked service expenses can be billed on a later day. Reassign those
  // rows to the order day ONLY for the daily attribution, never in the source ledger.
  const dayLines=projected.filter(l=>{
    if(l.source==='income')return l.orderDate===day;
    if(l.serviceDate<from||l.serviceDate>to)return false;
    if(l.orderId&&(!l.orderDate||l.orderDate<from||l.orderDate>to))return false;
    return (l.orderId?l.orderDate:l.serviceDate)===day;
  }).map(l=>l.source==='expense'?{...l,serviceDate:day}:l);
  const item=financialReport(dayLines,day,day,rates,listings,orders,report.order_units_complete,verifiedReturns);
  if(collectFby && scheme==='fbo'){
   for(const p of item.rows)if(p.master_code && p.buyouts>0){
    collectFby({day,article:p.article,enot:p.master_code,units:p.buyouts});
   }
  }
  ledger.add(item.rows,item.totals.common);
  // A full-day report includes common marketplace charges. If some SKUs lack
  // cost/transport, construct a separately labeled provisional structure
  // from only fully costed SKUs. Never attribute unknown costs to the MP.
  const included=item.rows.filter(r=>r.result!==null&&r.cogs!==null&&r.mayak!==null);
  const totals=(key:'income'|'result'|'cogs'|'mayak'|'packing'|'advertising')=>
   included.reduce((sum,r)=>sum+Number(r[key]??0),0);
  const complete=item.totals.result!==null;
  const structureIncome=complete?item.totals.income:totals('income');
  const structureProfit=complete?Number(item.totals.result):totals('result');
  const structureInbound=complete?item.totals.cogs+item.totals.mayak+item.totals.packing:totals('cogs')+totals('mayak')+totals('packing');
  const structureAd=complete?item.totals.advertising:totals('advertising');
  const advertising=advertisingPartial.total&&item.totals.advertising===0?null:item.totals.advertising;
  const hasKnownStructure=complete||included.length>0;
  const structure=hasKnownStructure?{
   income:structureIncome,profit:structureProfit,inbound:structureInbound,
   advertising:advertising===null&&structureAd===0?null:structureAd,
   marketplace:advertising===null?null:structureIncome-structureProfit-structureInbound-structureAd
  }:null;
  return {day,orders:item.totals.orders,buyouts:item.totals.buyouts,
   income:item.totals.income,result:item.totals.result,advertising,
   composition:structure,compositionPartial:!complete||advertisingPartial.total};
 });
 const dailyResult=daily.every(x=>x.result!==null)?daily.reduce((sum,x)=>sum+Number(x.result),0):null;
 const dailyReconciled=result.totals.result!==null&&dailyResult!==null&&dailyResult===result.totals.result;
 const [stockRun,ownStocks,products,statuses,vedOrders,vedItems]=await Promise.all([
  db.from('yandex_stock_sync_runs').select('id,snapshot_date').eq('status','success').order('created_at',{ascending:false}).limit(1).maybeSingle(),
  db.rpc('ozon_finance_stock_summary'),db.from('products').select('id,master_code').limit(10000),
  db.from('sku_marketplace_statuses').select('master_code,status').eq('marketplace','yandex_market').limit(10000),
  db.from('ved_orders').select('id,workflow_status,status').limit(10000),db.from('ved_order_items').select('product_id,ved_order_id,status,order_quantity,quantity').limit(10000)
 ]);
 const marketplaceStock=new Map<string,number>();let stockAvailable=false;
 if(stockRun.data&&!stockRun.error){for(let offset=0;;offset+=1000){const {data,error}=await db.from('yandex_stock_snapshots').select('offer_id,available').eq('sync_run_id',stockRun.data.id).order('id').range(offset,offset+999);if(error){marketplaceStock.clear();break;}for(const x of data??[])marketplaceStock.set(current(x.offer_id),(marketplaceStock.get(current(x.offer_id))??0)+Number(x.available??0));if(data.length<1000){stockAvailable=true;break;}}}
 const productCodes=new Map((products.data??[]).map(p=>[String(p.id),String(p.master_code??'')]));
 const ownByMaster=new Map<string,{main:number|null;ox:number|null}>();
 if(!ownStocks.error&&!products.error)for(const s of ownStocks.data??[]){const code=productCodes.get(String(s.product_id));if(!code)continue;const prev=ownByMaster.get(code);const max=(a:number|null,b:unknown)=>b==null?a:a==null?Number(b):Math.max(a,Number(b));ownByMaster.set(code,{main:max(prev?.main??null,s.main_stock),ox:max(prev?.ox??null,s.ox_stock)});}
 const statusByMaster=new Map((statuses.data??[]).map(x=>[x.master_code,x.status]));
 const vedStates=new Map((vedOrders.data??[]).map(x=>[x.id,x.workflow_status||x.status||'draft']));
 const chinaByMaster=new Map<string,number>();const chinaReady=!products.error&&!vedOrders.error&&!vedItems.error&&[...vedStates.values()].some(v=>['in_transit','dispatched','shipping','on_the_way'].includes(v));
 if(chinaReady)for(const x of vedItems.data??[]){if(!['in_transit','dispatched','shipping','on_the_way'].includes(vedStates.get(x.ved_order_id)??'')||['cancelled','received','rejected'].includes(x.status))continue;const code=productCodes.get(String(x.product_id));if(code)chinaByMaster.set(code,(chinaByMaster.get(code)??0)+Number(x.order_quantity??x.quantity??0));}
 const rows=result.rows.map(p=>{const own=p.master_code?ownByMaster.get(p.master_code):null;const manager=managerByKey.get(p.master_code??'article:'+p.article);return {...p,knownDaily:ledger.article(p.article),manager:manager??'Не назначен',dataGaps:manager?p.dataGaps:[...p.dataGaps,'Нет КМ'],marketplaceStock:stockAvailable?marketplaceStock.get(p.article)??0:null,mainStock:own?.main??null,oxStock:own?.ox??null,inChina:chinaReady&&p.master_code?chinaByMaster.get(p.master_code)??0:null,inCrossdock:null as number|null,discontinued:!!(p.master_code&&/выведен|выводится/i.test(statusByMaster.get(p.master_code)??''))};});
 // Per-source coverage audit. A sheet omitted by Yandex is UNKNOWN,
 // not an implicit zero-cost service; every source and income is visible.
 const audit=new Map<string,{rows:number;amount:number;excludedRows:number;excludedAmount:number;preserved:boolean}>();
 for(const line of lines){
  const day=line.source==='income'?line.orderDate:line.serviceDate;
  const source=line.source==='income'?'Транзакции по заказам и товарам':line.sheet;
  const old=audit.get(source)??{rows:0,amount:0,excludedRows:0,excludedAmount:0,preserved:false};
  old.preserved ||=Boolean((line as Line&{__carriedForward?:boolean}).__carriedForward);
  if(day>=from&&day<=to){
   old.rows+=1;old.amount+=line.amount;
  }else{
   // Provider order sheets also include transactions for orders created
   // before the selected window. Keep their values visible for audit but
   // never relabel historical orders as current-period income.
   old.excludedRows+=1;old.excludedAmount+=line.amount;
  }
  audit.set(source,old);
 }
 const expectedSources=['Транзакции по заказам и товарам',...rules.map(([name])=>name),'Реклама на Маркете'];
 const sourceAudit=expectedSources.map(name=>({
  name,kind:name==='Транзакции по заказам и товарам'?'income':'expense',
  rows:audit.get(name)?.rows??0,amount:audit.get(name)?.rows?audit.get(name)!.amount:null,
  excludedRows:audit.get(name)?.excludedRows??0,
  excludedAmount:audit.get(name)?.excludedRows?audit.get(name)!.excludedAmount:null,
  status:!audit.has(name)?'not_provided':audit.get(name)?.preserved?'preserved':'present'
 }));
 const fulfillment=includeSchemes&&!scheme?financeSchemes({
  from,to,lines:projected,orders,models,rates,listings,returns:verifiedReturns,managers:managerByKey,report:result,daily
 }):undefined;
 return {...result,knownDailyProfit:ledger.total(),fulfillment,rows,report,daily,dailyReconciled,deliveryIssues,deliveryGaps,sourceAudit,advertisingPartial,adReview,legacyDeliveries:delivery.legacy,
  scheme:scheme??null,stockDate:stockAvailable?stockRun.data?.snapshot_date??null:null};
}
