import {wbLogisticsRub} from "@/lib/wb/logistics.mjs";
import {after} from "next/server";
import { finance,scopeFor } from "@/lib/workspace/policy";
import {enotLinks,enotPrices,mergeEnotPrices} from "../../../../lib/enot-finance";
import { invoiceVersion } from "../../../../lib/wb/invoice-versions";
import { allocateInvoice, promotionAllocation, invoiceStart, accumulateMoney } from '../../../../lib/wb/invoice-allocation';
import {advertisingWindowKey,billedSkuDays} from "@/lib/wb/advertising-recovery.mjs";
import {auditFinanceIdentities} from "@/lib/wb/finance-cursor.mjs";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "../../../../lib/supabase/server";
import { createAdminClient } from "../../../../lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type FinanceLine = Record<string, unknown>;
type AdItem = { nm_id: number; date: string; campaign_id: number; spend: number; views: number; clicks: number; orders: number; sum_price: number; atbs:number };
const num = (v: unknown): number => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };
const dateOK = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v+"T00:00:00Z")) && new Date(v+"T00:00:00Z").toISOString().slice(0,10) === v;
const round = (v: number) => Math.round((v+Number.EPSILON)*100)/100;

async function access() {
  const session = await createClient();
  const { data: verified, error: authError } = await session.auth.getClaims();
  const claims = verified?.claims;
  const user = !authError && claims?.sub ? { id: claims.sub } : null;
  if (!user) throw new Error("Требуется авторизация");
  const db = createAdminClient();
  const { data, error } = await db.from("work_role_access").select("system_role,category_marketplace,admin_level,is_blocked,permissions").eq("user_id",user.id).maybeSingle();
  if (error || !data || data.is_blocked || !finance(scopeFor(data), "wb", false)) throw new Error("Недостаточно прав для финансовой аналитики");
}

async function wb(url: string, token: string) {
  const r=await fetch(url,{headers:{Authorization:token},cache:"no-store",signal:AbortSignal.timeout(50000)});
  if (r.status===204) return null;
  if (!r.ok) throw new Error("WB HTTP "+r.status+" ("+new URL(url).pathname+"): "+(await r.text()).slice(0,180));
  return await r.json() as unknown;
}

async function readPages<T>(load:(from:number,to:number)=>Promise<{data:T[]|null;error:unknown}>){
 const rows:T[]=[];for(let offset=0;;offset+=1000){const {data,error}=await load(offset,offset+999);if(error)throw error;rows.push(...(data??[]));if((data?.length??0)<1000)break;}return rows;
}

type Rate={nm_id:string;valid_from:string;cost_cents:number|null;mayak_cents:number|null;version:number};
function groupFinancial(lines:FinanceLine[],rates:Rate[]=[],sharedRates:Map<string,Rate[]>=new Map()) {
 const rateMap=new Map<string,Rate[]>();for(const r of rates){const a=rateMap.get(r.nm_id)??[];a.push(r);rateMap.set(r.nm_id,a);}for(const a of rateMap.values())a.sort((x,y)=>y.valid_from.localeCompare(x.valid_from));
  const byId=new Map<string,{nm_id:string;article:string;name:string;realization:number;gross_retail:number;to_transfer:number;delivery:number;storage_in_report:number|null;acceptance:number;penalty:number;deduction:number;rows:number;sales_units:number;return_units:number;net_transfer:number;cogs_estimate:number;mayak_estimate:number;cost_missing:boolean;mayak_missing:boolean;cost_rub:number|null;mayak_rub:number|null;operations:Record<string,{amount:number;count:number;realization:number;delivery:number;storage:number;penalty:number;deduction:number}>}>();
  for(const l of lines){
    const id=String(l.nmId ?? "0"), article=String(l.vendorCode ?? ""), name=String(l.title ?? l.subjectName ?? "");
    const key=id!=="0" ? id : "unallocated";
    let x=byId.get(key);
    if(!x){x={nm_id:key,article,name,realization:0,gross_retail:0,to_transfer:0,delivery:0,storage_in_report:null,acceptance:0,penalty:0,deduction:0,rows:0,sales_units:0,return_units:0,net_transfer:0,cogs_estimate:0,mayak_estimate:0,cost_missing:false,mayak_missing:false,cost_rub:null,mayak_rub:null,operations:{}};byId.set(key,x);}
    x.rows++;
    const op=String(l.sellerOperName ?? l.docTypeName ?? "Неизвестная операция");
    const transfer=num(l.forPay),sale=num(l.retailAmount),delivery=wbLogisticsRub(l);
    const doc=String(l.docTypeName??'').toLowerCase(),opName=op.toLowerCase();
    const sold=doc==='продажа'&&opName==='продажа',returned=doc==='возврат'&&opName==='возврат';
    // WB realization is the final buyer price. Return operations are negative,
    // regardless of the positive source absolute amounts.
    const sign=sold?1:returned?-1:0;
    x.realization+=sign*Math.abs(sale);
    x.gross_retail+=sign*Math.abs(num(l.retailPrice));
    x.to_transfer+=returned?-Math.abs(transfer):transfer;
    x.delivery+=delivery;
    const quantity=Math.max(0,num(l.quantity));
    if(sold)x.sales_units+=quantity;if(returned)x.return_units+=quantity;
    x.net_transfer+=returned?-Math.abs(transfer):transfer;
    if(quantity&&(sold||returned)){
      const d=String(l.rrDate??l.rrdDt??l.rrdDate??l.saleDt??'').slice(0,10);
      const rate=(rateMap.get(key)??[]).find(r=>r.valid_from<=d);
       const shared=(sharedRates.get(key)??[]).find(r=>r.valid_from<=d);
      const primary=rate && (!shared||rate.valid_from>shared.valid_from)?rate:shared;
      const costCents=primary?.cost_cents||shared?.cost_cents||rate?.cost_cents||null;
       const cost=costCents===null?null:Number(costCents)/100;
      const mayakCents=l.enotFbs===true?0:primary?.mayak_cents??shared?.mayak_cents??rate?.mayak_cents??null;
       const mayak=mayakCents===null?null:Number(mayakCents)/100;
      if(cost===null)x.cost_missing=true;else{x.cogs_estimate+=(sold?1:-1)*quantity*cost;x.cost_rub=cost;}
      if(sold){if(mayak===null)x.mayak_missing=true;else{x.mayak_estimate+=quantity*mayak;x.mayak_rub=mayak;}}
    }
    if(l.paidStorage!==undefined && l.paidStorage!==null) x.storage_in_report=round((x.storage_in_report??0)+num(l.paidStorage));x.acceptance+=num(l.paidAcceptance);x.penalty+=num(l.penalty);x.deduction+=num(l.deduction);
    const prev=x.operations[op]??{amount:0,count:0,realization:0,delivery:0,storage:0,penalty:0,deduction:0};
    x.operations[op]={amount:round(prev.amount+transfer),count:prev.count+1,realization:round(prev.realization+sale),delivery:round(prev.delivery+delivery),storage:round(prev.storage+num(l.paidStorage)),penalty:round(prev.penalty+num(l.penalty)),deduction:round(prev.deduction+num(l.deduction))};
  }
  return [...byId.values()].map(x=>{
   const cogs=x.cost_missing?null:round(x.cogs_estimate),mayak_expense=x.mayak_missing?null:round(x.mayak_estimate);
   const preliminary_result=cogs===null||mayak_expense===null?null:round(x.net_transfer-x.delivery-(x.storage_in_report??0)-x.acceptance-x.penalty-x.deduction-cogs-mayak_expense);
   return {...x,realization:round(x.realization),gross_retail:round(x.gross_retail),to_transfer:round(x.to_transfer),delivery:round(x.delivery),storage_in_report:x.storage_in_report==null?null:round(x.storage_in_report),acceptance:round(x.acceptance),penalty:round(x.penalty),deduction:round(x.deduction),buyouts:x.sales_units-x.return_units,cogs,mayak_expense,preliminary_result,missing_rates:[...(x.cost_missing?['Себестоимость']:[]),...(x.mayak_missing?['ТК Маяк']:[])]};
  });
}

const FINANCE_KEY="finance_detailed";
class FinanceCooldown extends Error {
  constructor(public retryAt:string) {super("Лимит WB. Повторный запрос разрешён после "+new Date(retryAt).toLocaleString("ru-RU",{timeZone:"Asia/Krasnoyarsk"})+" (Красноярск).");}
}
async function saveFinanceState(next:string,status:number|null,message:string){
 const db=createAdminClient();
 const {error}=await db.from("wb_sync_state").upsert({sync_key:FINANCE_KEY,next_allowed_at:next,last_http_status:status,last_message:message,updated_at:new Date().toISOString()},{onConflict:"sync_key"});
 if(error)throw new Error("Не удалось сохранить лимит WB: "+error.message);
}
async function beforeFinanceRequest(){
 const db=createAdminClient();
 const {data,error}=await db.from("wb_sync_state").select("next_allowed_at").eq("sync_key",FINANCE_KEY).maybeSingle();
 if(error)throw new Error("Не удалось проверить лимит WB: "+error.message);
 if(data?.next_allowed_at && Date.parse(data.next_allowed_at)>Date.now()) throw new FinanceCooldown(data.next_allowed_at);
 await saveFinanceState(new Date(Date.now()+75000).toISOString(),null,"Финансовый запрос отправлен; ограничение 75 секунд");
}
async function adStats(from:string,to:string,token:string):Promise<{items:AdItem[];campaigns:number;coverage:string;warning:string|null}>{
  const base="https://advert-api.wildberries.ru";
  const list=await wb(base+"/adv/v1/promotion/count",token) as {adverts?:Array<{status:number;advert_list?:Array<{advertId:number}>}>} | null;
  const ids=[...new Set((list?.adverts??[]).flatMap(g=>(g.advert_list??[]).map(c=>c.advertId)).filter(Boolean))];
  if(!ids.length) return {items:[],campaigns:0,coverage:"incomplete",warning:"Не обнаружены кампании в /adv/v1/promotion/count. Это не означает, что расходов не было. Проверить /adv/v1/adverts и рекламные списания."};
  // Fullstats has a strict rate limit; this initial route intentionally performs one request.
  if(ids.length>50) return {items:[],campaigns:ids.length,coverage:"incomplete",warning:"Найдено более 50 рекламных кампаний. Нужна очередь фоновой загрузки; нули по рекламе не показываем."};
  const u=new URL(base+"/adv/v3/fullstats");
  u.searchParams.set("ids",ids.join(","));u.searchParams.set("beginDate",from);u.searchParams.set("endDate",to);
  const result=await wb(u.toString(),token);
  if(result!==null&&!Array.isArray(result))throw new Error("Неизвестный формат fullstats");
  const resultRows=Array.isArray(result)?result as Array<Record<string,unknown>>:[];
  const items:AdItem[]=[];
  for(const campaign of resultRows){
    const campaign_id=num(campaign.advertId);
    const days=Array.isArray(campaign.days)?campaign.days as Array<Record<string,unknown>>:[];
    for(const day of days){
      const date=String(day.date??"").slice(0,10);
      const apps=Array.isArray(day.apps)?day.apps as Array<Record<string,unknown>>:[];
      for(const app of apps){
        const products=Array.isArray(app.nms)?app.nms as Array<Record<string,unknown>>:[];
        for(const product of products){
          const nm_id=num(product.nmId);
          if(!nm_id||date<from||date>to) continue;
          items.push({nm_id,date,campaign_id,spend:num(product.sum),views:num(product.views),clicks:num(product.clicks),orders:num(product.orders),sum_price:num(product.sum_price),atbs:num(product.atbs)});
        }
      }
    }
  }
  return {items,campaigns:ids.length,coverage:"stats_only",warning:"fullstats показывает статистику расхода, не подтверждённые списания. Сверка с рекламными актами /adv/v1/upd ещё не выполнена."};
}
export async function GET(request:NextRequest){
 try{
  await access();
  const db=createAdminClient();
  const from=request.nextUrl.searchParams.get("from")??"";
  const to=request.nextUrl.searchParams.get("to")??"";
  if(!dateOK(from)||!dateOK(to)||from>to||Date.parse(to)-Date.parse(from)>365*86400000)
    return NextResponse.json({ok:false,error:"Выберите корректный период до 366 дней"},{status:400});
  // Keep ALL previously published days and never read a single rolling job
  // as if its entire time interval had actual financial operations.
  const latestResult=await db.from('wb_finance_cache_jobs')
   .select('run_day,date_from,date_to,status,rows_saved,completed_at')
   .eq('status','complete').order('run_day',{ascending:false}).limit(1).maybeSingle();
  if(latestResult.error)throw latestResult.error;
  const latest=latestResult.data;
  const publications=()=>db.from('wb_finance_daily_snapshots')
   .select('snapshot_day,line_count,captured_at').gte('snapshot_day',from).lte('snapshot_day',to).order('snapshot_day');
  const snapshotsResult=await publications();
  if(snapshotsResult.error)throw snapshotsResult.error;
  const snapshots=snapshotsResult.data??[];
  const coveredDays=new Set(snapshots.filter(x=>x.line_count>0).map(x=>x.snapshot_day));
  const countDays=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
  const financeMissingDays=Array.from({length:countDays},(_,i)=>
   new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10)).filter(day=>!coveredDays.has(day));
  const lines=(await readPages<{payload:FinanceLine}>(async(a,b)=>{
   const q=await db.from('wb_finance_daily_lines').select('payload')
    .gte('snapshot_day',from).lte('snapshot_day',to)
    .order('snapshot_day').order('line_index').range(a,b);
   return {data:q.data,error:q.error};
  })).map(x=>x.payload);
  const end=await publications();
  if(end.error)throw end.error;
  if(JSON.stringify(end.data)!==JSON.stringify(snapshots))
   throw Error('Во время чтения изменились финансовые дни WB. Повторите расчёт.');
  const expected=snapshots.reduce((sum,x)=>sum+Number(x.line_count),0);
  if(lines.length!==expected)throw Error('Не совпали дневные строки WB: '+lines.length+' / '+expected);
  const rates=await readPages<Rate>(async(a,b)=>db.from('wb_finance_unit_rates')
    .select('nm_id,valid_from,cost_cents,mayak_cents,version').order('valid_from').order('nm_id').range(a,b));
  const aliases=await enotLinks(db,'wb');
  // Keep historic nmIds even when the item has disappeared from current stocks.
  const [listings,managers]=await Promise.all([
    readPages<{external_id:string;seller_article:string;master_code:string|null}>(async(a,b)=>{const q=await db.from('marketplace_listings').select('external_id,seller_article,master_code').eq('marketplace','wildberries').or('is_active.eq.true,enot_archive_code.not.is.null').order('id').range(a,b);return {data:q.data,error:q.error};}),
    Promise.resolve([] as Array<{master_code:string;manager_name:string}>)
  ]);
  const known=new Map(listings.map(l=>[String(l.external_id),l]));
  for(const l of aliases){
    const current=known.get(l.item);
    if(current) current.master_code ||= l.master_code;
    else listings.push({external_id:l.item,seller_article:l.article,master_code:l.master_code});
  }
  const [ymRates,ozonCosts,ozonMayak]=await Promise.all([
    readPages<{master_code:string;valid_from:string;cost_cents:number|null;mayak_cents:number|null;version:number}>(async(a,b)=>
      db.from('yandex_finance_rates').select('master_code,valid_from,cost_cents,mayak_cents,version').order('master_code').order('valid_from').range(a,b)),
    enotPrices(db,'ozon_finance_costs',to),enotPrices(db,'ozon_finance_mayak',to)
  ]);
  const sharedByMaster=new Map<string,Rate[]>();
  for(const r of mergeEnotPrices(ymRates,ozonCosts.data,ozonMayak.data)){
    if(!r.master_code)continue;
    const history=sharedByMaster.get(r.master_code)??[];
    history.unshift({...r,nm_id:''});
    sharedByMaster.set(r.master_code,history);
  }
  const masterById=new Map(listings.map(x=>[String(x.external_id),x.master_code]));
  const masterByArticle=new Map(listings.map(x=>[String(x.seller_article),x.master_code]));
  const sharedByNm=new Map<string,Rate[]>();
  for(const line of lines){const id=String(line.nmId??'0'),master=masterById.get(id)??masterByArticle.get(String(line.vendorCode??''));if(master&&!sharedByNm.has(id))sharedByNm.set(id,sharedByMaster.get(master)??[]);}
  const scheme=request.nextUrl.searchParams.get('scheme');
  if(scheme!==null&&!['fbw','fbs'].includes(scheme))return NextResponse.json({ok:false,error:'Неверная схема'},{status:400});
  let financialLines=lines;
  {
   const refFrom=new Date(Date.parse(from+'T00:00:00Z')-45*86400000).toISOString().slice(0,10);
   const sourceOrders=await readPages<{srid:string;warehouse_type:string}>(async(a,b)=>{const q=await db.from('wb_orders').select('srid,warehouse_type').gte('order_date',refFrom+'T00:00:00Z').lte('order_date',to+'T23:59:59Z').order('srid').range(a,b);return {data:q.data,error:q.error};});
   const bySrid=new Map(sourceOrders.filter(o=>o.srid).map(o=>[o.srid,o.warehouse_type==='Склад WB'?'fbw':o.warehouse_type==='Склад продавца'?'fbs':null]));
   financialLines=lines.filter(l=>{
    const office=String(l.officeName??'').toLowerCase();
    const kind=office==='склад wb'?'fbw':office.includes('склад поставщика')||office.includes('склад продавца')?'fbs':null;
    const model=kind??bySrid.get(String(l.srid??''));
    l.enotFbs=model==='fbs';
    return !scheme||model===scheme;
   });
  }
  const allGrouped=groupFinancial(financialLines,(rates??[]) as Rate[],sharedByNm);
  const unallocatedFinancial=allGrouped.find(x=>x.nm_id==='unallocated');
  const grouped=allGrouped.filter(x=>x.nm_id!=='unallocated');
  const promotionLine=(l:FinanceLine)=>String(l.sellerOperName??'').toLowerCase()==='удержание'&&/wb\s*продвижение/i.test(String(l.bonusTypeName??''));
  const financialLinesByDay=new Map<string,FinanceLine[]>();
  for(const line of financialLines){
   const date=String(line.rrDate??line.rrdDt??line.rrdDate??line.saleDt??'').slice(0,10);
   const bucket=financialLinesByDay.get(date);
   if(bucket)bucket.push(line);else financialLinesByDay.set(date,[line]);
  }
  const daily=Array.from({length:countDays},(_,i)=>{
   const day=new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10);
   const linesForDay=financialLinesByDay.get(day)??[];
   return {day,finance_complete:coveredDays.has(day),ad_complete:false,
    booked_advertising:coveredDays.has(day)?round(linesForDay.filter(promotionLine).reduce((sum,line)=>sum+Math.abs(num(line.deduction)),0)):null,
    orders_total:null as number|null,orders_by_nm:{} as Record<string,number>,
    rows:groupFinancial(linesForDay,(rates??[]) as Rate[],sharedByNm).map(row=>({
     nm_id:row.nm_id,revenue:row.gross_retail,profit:row.preliminary_result,orders:row.sales_units,buyouts:row.buyouts,
     cogs:row.cogs,mayak:row.mayak_expense,
    }))};
  });
  const storage=await readPages<{snapshot_day:string;nm_id:number|null;amount:number}>(async(a,b)=>{const q=await db.from('wb_finance_storage_daily').select('snapshot_day,nm_id,amount').gte('snapshot_day',from).lte('snapshot_day',to).order('snapshot_day').order('row_key').range(a,b);return {data:q.data,error:q.error};});
  const orders=await readPages<{nm_id:number;is_cancel:boolean;warehouse_type:string;order_date:string}>(async(a,b)=>{const q=await db.from('wb_orders') .select('nm_id,is_cancel,warehouse_type,order_date').gte('order_date',from+'T00:00:00Z').lte('order_date',to+'T23:59:59Z').order('order_date').order('srid').range(a,b);return {data:q.data,error:q.error};});
  // The v8 scheduler uses distinct daily keys. Read metadata only, never
  // transfer hundreds of campaign checkpoints to the finance screen.
  const weightFrom=daily.reduce((start,d)=>invoiceStart(d.day)<start?invoiceStart(d.day):start,from);
  const [scheduledJobs,adSnapshots,storageSnapshots,advertisingJob]=await Promise.all([
   db.from('wb_sync_state').select('sync_key,stage,updated_at,last_message')
    .gte('sync_key',advertisingWindowKey(from,from)).lte('sync_key',advertisingWindowKey(to,to))
    .order('updated_at',{ascending:false}),db.from('wb_finance_ad_snapshots').select('snapshot_day').gte('snapshot_day',weightFrom).lte('snapshot_day',to),db.from('wb_finance_storage_snapshots').select('snapshot_day').gte('snapshot_day',from).lte('snapshot_day',to),db.from('wb_sync_state').select('sync_key,stage,last_message,last_http_status,updated_at').in('sync_key',['wb_ad_fullstats_progress','wb_ad_fullstats_recent_progress'])]);if(adSnapshots.error)throw adSnapshots.error;if(storageSnapshots.error)throw storageSnapshots.error;if(advertisingJob.error)throw advertisingJob.error;
  const weightedAds=await readPages<{snapshot_day:string;campaign_id:number;nm_id:number;spend:number;views:number;clicks:number;orders:number;sum_price:number;payload:Record<string,unknown>|null}>(async(a,b)=>{const q=await db.from('wb_finance_ad_daily').select('snapshot_day,campaign_id,nm_id,spend,views,clicks,orders,sum_price,payload').gte('snapshot_day',weightFrom).lte('snapshot_day',to).order('snapshot_day').order('campaign_id').order('nm_id').range(a,b);return {data:q.data,error:q.error};});
  const ads=weightedAds.filter(row=>row.snapshot_day>=from);
  const ordersByDay=new Map<string,{all:number;byNm:Record<string,number>}>();
  for(const o of orders){
   if(scheme&&(scheme==='fbw'?o.warehouse_type!=='Склад WB':o.warehouse_type!=='Склад продавца'))continue;
   const d=String(o.order_date??'').slice(0,10),current=ordersByDay.get(d)??{all:0,byNm:{}};
   current.all++;const key=String(o.nm_id);current.byNm[key]=(current.byNm[key]??0)+1;ordersByDay.set(d,current);
  }
  const billedDays=scheme?new Set<string>():billedSkuDays(daily.map(d=>d.day),scheduledJobs.data??[],ads);
  const adCoveredDays=new Set((adSnapshots.data??[]).map(row=>row.snapshot_day));
  for(const row of daily){
   const source=ordersByDay.get(row.day);
   row.orders_total=source?.all??null;
   row.orders_by_nm=source?.byNm??{};
   row.ad_complete=!scheme&&adCoveredDays.has(row.day);
  }
  const orderByNm=new Map<string,{orders:number;cancelled:number}>();for(const row of orders.filter(o=>!scheme||(scheme==='fbw'?o.warehouse_type==='Склад WB':o.warehouse_type==='Склад продавца'))){const key=String(row.nm_id),v=orderByNm.get(key)??{orders:0,cancelled:0};v.orders++;if(row.is_cancel)v.cancelled++;orderByNm.set(key,v);}
  const storageByNm=new Map<string,number>();for(const row of storage)if(row.nm_id)storageByNm.set(String(row.nm_id),(storageByNm.get(String(row.nm_id))??0)+num(row.amount));
  const expectedDays=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;

  const listingByNm=new Map(listings.map(x=>[String(x.external_id),x]));
  const listingByArticle=new Map(listings.map(x=>[String(x.seller_article),x]));
  const managerByMaster=new Map(managers.map(x=>[String(x.master_code),String(x.manager_name)]));
  const enriched=grouped.map(row=>{
    const listing=listingByNm.get(row.nm_id)??listingByArticle.get(row.article),master=listing?.master_code??null;
    const manager=master?managerByMaster.get(master):null;
    return {...row,master_code:master,manager:'—',
      missing_rates:[...row.missing_rates,...(!master?['Код товара (ЕНОТ)']:[])],
      order_count:orderByNm.get(row.nm_id)?.orders??0,cancel_count:orderByNm.get(row.nm_id)?.cancelled??0,
      external_storage:scheme?null:storageByNm.has(row.nm_id)?round(storageByNm.get(row.nm_id)!):null};
  });

  // Financial reports book storage and WB Promotion without nmId. Product-level
  // snapshots supply only allocation weights, NOT an additional cash expense.
  const storageLine=(l:FinanceLine)=>num(l.paidStorage)!==0||/^хранение$/i.test(String(l.sellerOperName??''));
  const bookedPromo=financialLines.filter(promotionLine).reduce((total,l)=>total+Math.abs(num(l.deduction)),0);
  const bookedPromoCommon=financialLines.filter(l=>num(l.nmId)===0&&promotionLine(l)).reduce((total,l)=>total+Math.abs(num(l.deduction)),0);
  const bookedStorageCommon=financialLines.filter(l=>num(l.nmId)===0).reduce((total,l)=>total+Math.abs(num(l.paidStorage)),0);
  const otherDeductions=financialLines.filter(l=>num(l.deduction)!==0&&!promotionLine(l))
   .reduce((total,l)=>total+Math.abs(num(l.deduction)),0);
  const adItems:AdItem[]=scheme?[]:ads.map(row=>({nm_id:Number(row.nm_id),date:row.snapshot_day,campaign_id:Number(row.campaign_id),spend:Number(row.spend),views:Number(row.views),clicks:Number(row.clicks),orders:Number(row.orders),sum_price:Number(row.sum_price),atbs:num((row.payload as Record<string,unknown>|null)?.atbs)}));
  const adsComplete=!scheme&&daily.every(d=>adCoveredDays.has(d.day));
  const storageComplete=!scheme&&(storageSnapshots.data?.length??0)===expectedDays;
  const ordersComplete=orders.length>0;
  if(adSnapshots.error || storageSnapshots.error) throw adSnapshots.error ?? storageSnapshots.error;
  const storageDays=new Set((storageSnapshots.data??[]).map(r=>r.snapshot_day));
  const adSplit=new Map<string,number>(), storageSplit=new Map<string,number>();
  const directPromo=new Map<string,number>();
  const versions:ReturnType<typeof invoiceVersion>[]=[];
  let allocationState:'pending'|'provisional'|'confirmed'=scheme?'pending':adsComplete?'confirmed':'provisional';
  for(const {day,finance_complete} of daily){
    if(scheme||!finance_complete)continue;
    const lines=financialLinesByDay.get(day)??[];
    const direct=new Map<string,number>();
    let common=0,storageAmount=0;
    for(const line of lines){
      const id=String(line.nmId),amount=Math.abs(num(line.deduction));
      if(num(line.nmId)===0)storageAmount+=Math.abs(num(line.paidStorage));
      if(!promotionLine(line))continue;
      if(num(line.nmId)>0)direct.set(id,(direct.get(id)??0)+amount);
      else common+=amount;
    }
    if(common||direct.size){
      const start=invoiceStart(day);
      const weights=weightedAds.filter(a=>a.snapshot_day>=start&&a.snapshot_day<=day)
        .map(a=>({nm_id:Number(a.nm_id),spend:Number(a.spend)}));
      const complete=Array.from({length:start===day?1:7},(_,i)=>
        adCoveredDays.has(new Date(Date.parse(start)+i*86400000).toISOString().slice(0,10))).every(Boolean);
      const split=promotionAllocation(common,weights,direct,complete,true);
      if(split.state==='pending'||allocationState==='confirmed')allocationState=split.state;
      accumulateMoney(adSplit,split.split);
      accumulateMoney(directPromo,direct);
      versions.push(invoiceVersion(start,day,common+[...direct.values()].reduce((a,b)=>a+b,0),common,direct,split));
    }
    if(storageAmount&&storageDays.has(day)){
      const weights=new Map<string,number>();
      for(const a of storage)if(a.snapshot_day===day&&a.nm_id){
        const id=String(a.nm_id);
        weights.set(id,(weights.get(id)??0)+Math.max(0,num(a.amount)));
      }
      accumulateMoney(storageSplit,allocateInvoice(storageAmount,weights));
    }
  }
  const promotion={state:allocationState,attributed:(id:string)=>{
    if(scheme||(!directPromo.has(id)&&!adSplit.has(id)&&allocationState!=='confirmed'))return null;
    return round((directPromo.get(id)??0)+(adSplit.get(id)??0));
  }};
  let versionSaved=true;
  if(versions.length){
    const saved=await db.from('wb_invoice_allocations').upsert(versions,{onConflict:'digest',ignoreDuplicates:true});
    versionSaved=!saved.error;
  }
  const recorded=new Set(enriched.map(r=>r.nm_id));
  // Include products that have storage/advertising fees but no sales this month.
  for(const nm of new Set([...adSplit.keys(),...storageSplit.keys()])){
   if(recorded.has(nm))continue;
   const listing=listingByNm.get(nm);
   const synthetic=groupFinancial([{nmId:Number(nm),vendorCode:listing?.seller_article??'',subjectName:'',quantity:0}],(rates??[]) as Rate[],sharedByNm)[0];
   const master=listing?.master_code??null,manager=master?managerByMaster.get(master)??null:null;
   enriched.push({...synthetic,rows:0,operations:{},master_code:master,manager:'—',
    order_count:orderByNm.get(nm)?.orders??0,cancel_count:orderByNm.get(nm)?.cancelled??0,
    missing_rates:[...(!master?['Код товара (ЕНОТ)']:[])],
    external_storage:storageByNm.get(nm)??null});
  }
  const allocatedRows=enriched.map(row=>{
   const bookAd=adSplit.get(row.nm_id)??0,bookStorage=storageSplit.get(row.nm_id)??0;
   const directStorage=row.storage_in_report??0;
   const financialStorage=bookStorage+directStorage;
   return {...row,allocated_ad:promotion.attributed(row.nm_id),
    allocated_storage:storageComplete?round(financialStorage):null,
    external_storage:storageComplete?round(financialStorage):row.external_storage,
    preliminary_result:row.preliminary_result===null?null:round(row.preliminary_result-bookAd-bookStorage)};
  });
  const attributedAd=[...adSplit.values()].reduce((a,b)=>a+b,0),attributedStorage=[...storageSplit.values()].reduce((a,b)=>a+b,0);
  // Only genuine 'other' fees belong to the unallocated register.
  // Advertising and storage are accounted for above or explicitly pending.
  const commonMap=new Map<string,{name:string;amount:number;days:Map<string,{date:string;amount:number;count:number}>}>();
  for(const l of financialLines){
   if(num(l.nmId)!==0||promotionLine(l)||storageLine(l))continue;
   const name=String(l.sellerOperName??l.docTypeName??'Прочие операции'),day=String(l.rrDate??l.rrdDt??l.rrdDate??l.saleDt??'').slice(0,10);
   const amount=num(l.forPay)-wbLogisticsRub(l)-num(l.paidStorage)-num(l.paidAcceptance)-num(l.penalty)-num(l.deduction);
   if(Math.abs(amount)<.005)continue;
   const entry=commonMap.get(name)??{name,amount:0,days:new Map<string,{date:string;amount:number;count:number}>()};
   entry.amount+=amount;const item=entry.days.get(day)??{date:day,amount:0,count:0};item.amount+=amount;item.count++;entry.days.set(day,item);commonMap.set(name,entry);
  }
  const unallocated=[...commonMap.values()].filter(v=>Math.abs(v.amount)>.005).map(v=>({name:v.name,amount:round(v.amount),daily:[...v.days.values()].sort((a,b)=>a.date.localeCompare(b.date))}));
  const pendingAd=round(Math.max(0,bookedPromoCommon-attributedAd)),pendingStorage=round(Math.max(0,bookedStorageCommon-attributedStorage));
  const relevantAdJobs=(advertisingJob.data??[]).flatMap(job=>{try{
   const progress=JSON.parse(job.last_message??'{}') as Record<string,unknown>;
   return typeof progress.from==='string'&&typeof progress.to==='string'&&progress.from<=to&&progress.to>=from?[{job,progress}]:[];
  }catch{return [];}});
  relevantAdJobs.sort((a,b)=>Number(b.job.sync_key==='wb_ad_fullstats_recent_progress')-Number(a.job.sync_key==='wb_ad_fullstats_recent_progress')||String(b.job.updated_at??'').localeCompare(String(a.job.updated_at??'')));
  const dailyKeys=new Set(daily.map(d=>advertisingWindowKey(d.day,d.day)));
  const scheduled=(scheduledJobs.data??[]).find(job=>dailyKeys.has(job.sync_key));
  const legacy=relevantAdJobs[0]?.job;
  const useScheduled=!!scheduled&&(!legacy||String(scheduled.updated_at)>=String(legacy.updated_at));
  const selectedAdJob=useScheduled?scheduled:legacy;
  const adProgress:Record<string,unknown>=useScheduled?{}:relevantAdJobs[0]?.progress??{};
  const stage=adsComplete?'complete':useScheduled||adItems.length?'partial':selectedAdJob?.stage??'not_started';
 if(process.env.PANDA_SCHEDULER_STATUS_FILE&&!scheme&&!financeMissingDays.length)after(async()=>{
  try{await (await import("@/lib/notifications/publish")).reportEvents("wildberries",from,to,allocatedRows,auditFinanceIdentities(lines).duplicates)}
  catch{console.error("Notification observer unavailable: wildberries")}
 });
   return NextResponse.json({ok:true,from,to,ad_allocation:promotion.state,allocation_version_saved:versionSaved,finance_missing_days:financeMissingDays,finance_covered_days:coveredDays.size,scheme:scheme??null,unallocated,unallocated_financial:round((unallocatedFinancial?.preliminary_result??0)+attributedAd+attributedStorage),pending_allocation:{advertising:pendingAd,storage:pendingStorage},attributed:{advertising:round(attributedAd),storage:round(attributedStorage),storage_method:'invoice_weighted_by_paid_storage_nm_id'},ad_sync:{stage,last_error:adProgress.last_error??null,processed:adProgress.next??0,total:Array.isArray(adProgress.ids)?adProgress.ids.length:0,updated_at:selectedAdJob?.updated_at??null,from:adProgress.from??null,to:adProgress.to??null,unconfirmed:Array.isArray(adProgress.deferred)?adProgress.deferred.length:0,reconciliation:adProgress.reconciliation??null},promotion_actual:round(bookedPromo),advertising_booked:!scheme&&!financeMissingDays.length?round(bookedPromo):null,other_deductions:round(otherDeductions),financial_rows:financialLines.length,finance_identity_audit:auditFinanceIdentities(lines),daily,rows:allocatedRows,
    ads:{items:adItems,campaigns:new Set(ads.map(x=>x.campaign_id)).size,coverage:scheme?'not_attributed':adsComplete?'cached_complete':adItems.length?'cached_partial':'not_loaded',warning:scheme?'Не связанные с SRID рекламные списания исключены.':adsComplete?null:'Кампании со списаниями сверены по артикулам за '+billedDays.size+' из '+daily.length+' дн. Статистика всех кампаний неполная.'},
    orders:{rows:orders.length,coverage:ordersComplete?'cached_partial':'not_loaded'},storage:{rows:storage.length,coverage:storageComplete?'cached_complete':storage.length?'cached_partial':'not_loaded'},
    coverage:{finance:financeMissingDays.length?'cached_partial':'cached_complete',advertising:adsComplete?'cached_complete':adItems.length?'cached_partial':'not_loaded',paid_storage:storageComplete?'cached_complete':storage.length?'cached_partial':'not_loaded',orders:ordersComplete?'cached_partial':'not_loaded',advertising_actual_charges:'not_loaded'},
    cache:{status:financeMissingDays.length?'partial':'complete',runDay:latest?.run_day??null,from:from,to:to,completedAt:latest?.completed_at??null,rowsSaved:lines.length},
    notice:'Отсутствующие дни финансов WB обозначены как ожидаемые, оперативные заказы сохранены отдельно. Розничный оборот отражает продажи по полной цене минус возвраты. Рекламные и складские списания из финансового отчёта учтены в финансовом результате один раз. Реклама распределяется по доступной статистике товаров. При завершении сверки доли пересчитываются. Пока нет данных для распределения, списание остаётся в общем результате.'});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:String(e)},{status:500});}
}
