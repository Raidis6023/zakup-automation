import {sellerPlan} from "../../../../lib/ozon/seller-campaigns";
import {dailyMoneySelection} from "../../../../lib/ozon/campaign-metrics";
import {getPerformanceToken,PerformanceTokenFailure} from "@/lib/server/ozon-performance-token";
import {createAdminClient} from '../../../../lib/supabase/admin';
import {getOzonCredentials} from '../../../../lib/integrations/secrets';

type SourceRow={sku?:string|number;campaignId?:string|number;date?:string;
 expense?:string|number;views?:string|number;clicks?:string|number;
 toCart?:string|number;orders?:string|number;sales?:string|number};
type StoredRow={account_key:string;day:string;sku:string;campaign_id:string;
 expense_rub:number;views:number|null;clicks:number|null;carts:number|null;
 orders:number|null;revenue_rub:number|null;metrics_version:number};
type Discovery={ids:string[];authoritative:boolean;note:string;costs?:Map<string,number|null>};
const money=(v:unknown):number|null=>{
 if(v===null||v===undefined||v==='')return null;
 const n=Number(String(v).replace(',','.'));return Number.isFinite(n)?n:null;
};
const integer=(v:unknown)=>{const x=money(v);return x===null?null:Math.round(x)};
const dayShift=(day:string,delta:number)=>new Date(Date.parse(day+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
const isId=(s:string)=>/^\d{4,24}$/.test(s);
const MAX_QUERIES=65;

/** Extract campaign IDs from the Ozon campaign/product JSON report, without
 * making up IDs or mistaking ordinary SKU and product IDs for campaign IDs.
 */
export function campaignIdsFromReport(data:unknown):string[]{
 const ids=new Set<string>();
 function walk(node:unknown,depth=0){
  if(depth>8||!node)return;
  if(Array.isArray(node)){for(const item of node)walk(item,depth+1);return;}
  if(typeof node!=='object')return;
  const object=node as Record<string,unknown>;
  const mode=String(object.advObjectType??object.objectType??'').toUpperCase();
  const payment=String(object.paymentType??'').toUpperCase();
  if(mode&&mode!=='SKU')return;
  if(payment&&payment!=='CPC')return;
  // The selected day's spend matters even after archival.
  const candidate=object.campaignId??object.campaign_id??object.campaignID;
  // Some campaign-list responses use id instead of campaignId.
  const derived=candidate??(object.title!==undefined||object.campaignName!==undefined?object.id:undefined);
  if((typeof derived==='string'||typeof derived==='number')&&isId(String(derived)))ids.add(String(derived));
  for(const key of ['list','rows','result','data','report','campaigns','items','statistics','content']){
   if(object[key]!==undefined)walk(object[key],depth+1);
  }
 }
 walk(data);return [...ids];
}
async function discoverCampaigns(access:string,day:string):Promise<Discovery>{
 const selected=await dailyMoneySelection(day,async path=>{
  const response=await fetch("https://api-performance.ozon.ru"+path,{cache:"no-store",
   headers:{Authorization:"Bearer "+access},signal:AbortSignal.timeout(22000)});
  if(!response.ok)throw Error("Ozon selection HTTP "+response.status);
  return response;
 },{},true);
 if(!selected)return {ids:[],authoritative:false,note:"Нужны полные отчёты расходов и продаж за "+day};
 // CPC accepts only product campaign IDs. The historical worker handles
 // expense-only campaigns from other ad types.
 const productIds=selected.raw.trim().startsWith("{")||selected.raw.trim().startsWith("[")?
  campaignIdsFromReport(JSON.parse(selected.raw)):selected.product;
 const money=new Set(selected.ids);
 return {ids:productIds.filter(id=>money.has(id)),authoritative:!selected.provisional,costs:selected.costs,
  note:selected.provisional?"Предварительные данные CPC за "+day+", ожидается отчёт расходов Ozon":"Расходы или продажи Ozon за "+day};
}
// This verifies product CPC only. Historical advertising still requires the ledger.
export function matchesProductCosts(costs:Map<string,number|null>,ids:string[],rows:Iterable<Pick<StoredRow,"campaign_id"|"expense_rub">>){
 const totals=new Map<string,number>();
 const selected=new Set(ids);
 if(!ids.length||selected.size!==ids.length)return false;
 for(const [id,value] of costs){
  if(value===null||(!selected.has(id)&&value!==0))return false;
 }
 for(const row of rows){
  const cents=row.expense_rub*100;
  if(!selected.has(row.campaign_id)||!Number.isSafeInteger(Math.round(cents))||cents<0)return false;
  totals.set(row.campaign_id,(totals.get(row.campaign_id)??0)+cents);
 }
 return ids.every(id=>costs.has(id)&&totals.has(id)&&costs.get(id)===Math.round(totals.get(id)!))&&[...totals.values()].some(v=>v>0);
}
function normalize(entry:SourceRow,day:string):StoredRow{
 if(!entry||typeof entry!=='object')throw Error('Ozon CPC: некорректная строка');
 const sku=String(entry.sku??''),campaign=String(entry.campaignId??''),date=String(entry.date??'').slice(0,10);
 if(!isId(sku)||!isId(campaign)||date!==day)throw Error('Ozon CPC: некорректный SKU/кампания/дата');
 const cost=money(entry.expense);
 if(cost===null||cost<0)throw Error('Ozon CPC: в строке отсутствует подтверждённый расход');
 return {account_key:'main',day,sku,campaign_id:campaign,
  expense_rub:cost,views:integer(entry.views),clicks:integer(entry.clicks),
  carts:integer(entry.toCart),orders:integer(entry.orders),
  revenue_rub:money(entry.sales),metrics_version:2};
}
/** Daily CPC is a weight for distributing ledger advertising charges, never
 * an extra profit-and-loss debit. Dates earlier than yesterday require the
 * independent historical-CSV import.
 */
export async function runDailySkuAdvertising(requestedDay?:string){
 const db=createAdminClient();
 const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 const yesterday=dayShift(today,-1);
 const day=requestedDay??yesterday,start=Date.now();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||
  new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day||
  day!==yesterday)
  return {ok:false,day,error:'Оперативный метод CPC Ozon доступен только за вчера; для истории нужен асинхронный отчёт кампаний',rows_saved:0};
 const log=async(status:'complete'|'empty'|'failed',n:number,expense:number,error?:string)=>{
  const q=await db.from('ozon_finance_ad_sku_sync_status').upsert({
   account_key:'main',day,source:'cpc_sku_current',status,rows_saved:n,
   expense_rub:Math.round(expense*100)/100,last_error:error??null,checked_at:new Date().toISOString()
  },{onConflict:'account_key,day,source'});
  if(q.error)throw Error('Ozon CPC audit: '+q.error.message);
 };
 let saved=0,cost=0;
 try{
  const {performanceClientId:id,performanceClientSecret:secret}=await getOzonCredentials();
  if(!id||!secret)throw Error('Не заданы Performance Client ID/Secret');
  const access=await getPerformanceToken(id,secret);
  const seller=await db.rpc("ozon_seller_campaigns",{p_from:day,p_to:day});
  if(seller.error)throw seller.error;
  const plan=sellerPlan(seller.data,day);
  const discovery:Discovery=plan.published&&plan.ids.length?
   {ids:plan.ids,authoritative:!plan.invalid,costs:plan.costs,note:"Кампании из начислений Seller"}:
   await discoverCampaigns(access,day);
  if(!discovery.ids.length)throw Error('Ozon CPC: не удалось определить ни одной кампании. '+discovery.note);
  const rows=new Map<string,StoredRow>(),invalidIds=new Set<string>();
  let requests=0,exhausted=false;
  const fetchBatch=async(batch:string[]):Promise<void>=>{
   if(!batch.length)return;
   if(requests>=MAX_QUERIES||Date.now()-start>165000){
    exhausted=true;throw Error('Лимит времени/запросов Ozon CPC, осталось кампаний: '+batch.length);
   }
   requests++;
   const result=await fetch('https://api-performance.ozon.ru/api/client/statistics/products/sku',{
    method:'POST',cache:'no-store',
    headers:{Authorization:'Bearer '+access,'Content-Type':'application/json',Accept:'application/json'},
    body:JSON.stringify({dateFrom:day,dateTo:day,campaignIds:batch}),signal:AbortSignal.timeout(26000)});
   if(!result.ok){
    const raw=(await result.text()).slice(0,230);
    // A batch may contain campaigns of a different advertising type.
    // Isolate rejected IDs without ever treating them as zero spending.
    if(result.status===400&&/empty campaigns/i.test(raw)){
     if(batch.length===1){invalidIds.add(batch[0]);return}
     const mid=Math.floor(batch.length/2);
     await fetchBatch(batch.slice(0,mid));await fetchBatch(batch.slice(mid));return;
    }
    throw Error('Ozon CPC HTTP '+result.status+' '+raw);
   }
   const parsed=await result.json() as {rows?:unknown;hasNext?:boolean;nextPageToken?:string;totalCount?:number};
   if(!Array.isArray(parsed.rows))throw Error('Ozon CPC: нет массива rows в ответе');
   const meta=parsed as Record<string,unknown>;
   if(parsed.hasNext||parsed.nextPageToken||meta.hasMore||meta.has_next||meta.nextCursor||Number(parsed.totalCount??meta.total_count)>parsed.rows.length){
    if(batch.length===1)throw Error('Ozon CPC: неполный пакет SKU');
    const mid=Math.floor(batch.length/2);
    await fetchBatch(batch.slice(0,mid));await fetchBatch(batch.slice(mid));return;
   }
   for(const raw of parsed.rows){
    const line=normalize(raw as SourceRow,day),key=line.campaign_id+'|'+line.sku;
    if(!batch.includes(line.campaign_id))throw Error("Ozon CPC: незапрошенная кампания");
    // Different batches never overwrite each other; duplicate identical lines
    // are a provider fault, not permission to double count advertising.
    if(rows.has(key))throw Error('Ozon CPC: дублируются кампания и SKU '+key);
    rows.set(key,line);
   }
  };
  // Explicit campaignIds is REQUIRED in practice: Ozon responds
  // with HTTP 400 "empty campaigns" if omitted.
  const batchErrors:string[]=[];
  for(let i=0;i<discovery.ids.length;i+=30){
   try{await fetchBatch(discovery.ids.slice(i,i+30));}
   catch(e){
    const m=e instanceof Error?e.message:'Ошибка рекламного пакета';
    batchErrors.push(m);
    // Throttling or a time limit must not discard the successful batches.
    if(/HTTP 429|HTTP 503|Лимит времени|timeout/i.test(m))break;
   }
  }
  for(const part of Array.from(rows.values()).reduce<StoredRow[][]>((out,row,i)=>{
   if(i%150===0)out.push([]);out[out.length-1].push(row);return out;
  },[])){
   const insert=await db.from('ozon_finance_ad_sku_daily').upsert(part,{
    onConflict:'account_key,day,sku,campaign_id'
   });
   if(insert.error)throw Error('Ozon CPC: запись в Supabase: '+insert.error.message);
  }
  saved=rows.size;cost=[...rows.values()].reduce((v,row)=>v+row.expense_rub,0);
  const incomplete=!discovery.authoritative||invalidIds.size>0||exhausted||batchErrors.length>0;
  let reconciled=false;
  if(!incomplete&&discovery.costs&&matchesProductCosts(discovery.costs,discovery.ids,rows.values())){
   // Upserts cannot remove stale SKU rows from an earlier attempt.
   const persisted=await db.from("ozon_finance_ad_sku_daily").select("sku",{count:"exact",head:true})
    .eq("account_key","main").eq("day",day);
   reconciled=!persisted.error&&persisted.count===saved;
   if(reconciled)discovery.note="Расходы CPC по SKU совпали с товарным отчётом каждой кампании за "+day+"; общая реклама сверяется отдельно";
  }
  const partial=incomplete||!reconciled;
  if(!incomplete&&!reconciled)discovery.note="Предварительные данные CPC: суммы кампаний по SKU не подтверждены за "+day;
  const reason=partial?discovery.note+(invalidIds.size?'; Ozon отклонил кампаний: '+invalidIds.size:'')+(batchErrors.length?'; ошибки: '+batchErrors.slice(0,2).join(' / '):''):'';
  await log(partial?'failed':saved?'complete':'empty',saved,cost,reason||undefined);
  return {ok:!partial,day,rows_saved:saved,expense_rub:Math.round(cost*100)/100,
   campaign_ids:discovery.ids.length,rejected_campaign_ids:invalidIds.size,
   state:partial?'partial':saved?'complete':'empty',source:discovery.note,
   ...(partial?{error:'Данные неполные: '+reason}:{})};
 }catch(error){
  const message=error instanceof Error?error.message:'Неизвестная ошибка Ozon CPC';
  // We may have inserted data during an earlier successful attempt. Never
  // delete the prior day or label an error as zero advertising.
  await log('failed',saved,cost,message.slice(0,250));
  return {ok:false,day,error:message.slice(0,300),rows_saved:saved,...(error instanceof PerformanceTokenFailure&&error.status===429?{diagnostic_code:'RATE_LIMIT',provider_http_status:429,provider_path:error.path,retryAt:error.retryAt?new Date(error.retryAt).toISOString():null}:{})};
 }
}
