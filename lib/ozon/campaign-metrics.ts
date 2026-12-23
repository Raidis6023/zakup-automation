export type CampaignLine={sku:string;day:string;expense:number;views:number|null;clicks:number|null;carts:number|null;orders:number|null;revenue:number|null};
export type MetricTotals<Expense extends number|null=number>={expense:Expense;views:number|null;clicks:number|null;carts:number|null;orders:number|null;revenue:number|null};
export function campaignMetrics(x:MetricTotals<number|null>){
 const {expense,revenue,views,clicks,orders}=x;
 return {...x,
  drr:expense!==null&&revenue!==null&&revenue>0?expense/revenue:null,
  ctr:views!==null&&views>0&&clicks!==null?clicks/views:null,
  cpm:expense!==null&&views!==null&&views>0?expense/views*1000:null,
  cpc:expense!==null&&clicks!==null&&clicks>0?expense/clicks:null,
  cpo:expense!==null&&orders!==null&&orders>0?expense/orders:null,
 };
}
export function sumCampaignMetrics(rows:MetricTotals[]):MetricTotals;
export function sumCampaignMetrics(rows:MetricTotals<number|null>[]):MetricTotals<number|null>;
export function sumCampaignMetrics(rows:MetricTotals<number|null>[]):MetricTotals<number|null>{
 const total=(k:keyof MetricTotals)=>rows.some(r=>r[k]===null)?null:rows.reduce((s,r)=>s+(r[k]??0),0);
 return {expense:total('expense'),views:total('views'),clicks:total('clicks'),carts:total('carts'),orders:total('orders'),revenue:total('revenue')};
}
const norm=(s:string)=>s.toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/₽/g,' руб ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function csv(text:string){const out:string[][]=[];let row:string[]=[],cell='',quote=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quote&&text[i+1]==='"'){cell+='"';i++;}else quote=!quote;}else if(c===';'&&!quote){row.push(cell.trim());cell='';}else if((c==='\r'||c==='\n')&&!quote){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell.trim());if(row.some(Boolean))out.push(row);row=[];cell='';}else cell+=c;}if(quote)throw Error('Unterminated campaign CSV');row.push(cell.trim());if(row.some(Boolean))out.push(row);return out;}
const number=(s:string):number|null=>{const v=s.trim().replace(/[₽\s\u00a0]/g,'').replace(',','.');if(!v||v==='-'||v==='—')return null;if(!/^\d+(?:\.\d+)?$/.test(v))throw Error('Некорректная метрика рекламного отчёта');return Number(v);};
export function campaignHeaders(text:string){return csv(text.replace(/^\uFEFF/,'')).slice(0,40).find(row=>{const h=row.map(norm);return h.some(x=>['sku','озон sku','код sku'].includes(x))&&h.some(x=>x.startsWith('расход')||['spend','expense'].includes(x));})??[];}
export function parseCampaignCSV(text:string,from:string,to:string):CampaignLine[]{
 const lines=csv(text.replace(/^\uFEFF/,''));let head=-1,sku=-1,cost=-1;
 for(let i=0;i<Math.min(40,lines.length);i++){const a=lines[i].map(norm);sku=a.findIndex(x=>['sku','озон sku','код sku'].includes(x));cost=a.findIndex(x=>x.startsWith('расход')||['spend','expense'].includes(x));if(sku>=0&&cost>=0){head=i;break;}}
 if(head<0)throw Error('CSV does not contain SKU and advertising expense columns');
 const headers=lines[head].map(norm),find=(names:string[])=>headers.findIndex(s=>names.includes(s));
 const cols={views:find(['показы','views','impressions']),clicks:find(['клики','clicks']),carts:find(['в корзину','добавления в корзину','корзина','to cart','tocart']),orders:headers.findIndex(s=>s==='orders'||/^(заказы|заказано товаров|продано товаров|покупки)( |$)/.test(s)&&!s.includes('модел')),revenue:headers.findIndex(s=>s==='revenue'||/^(выручка|сумма заказов|заказано на сумму|продажи в продвижении|продажи р|продажи руб)( |$)/.test(s)&&!s.includes('модел'))};
 const dateCol=find(['дата','день','date','дата отчета','report date']);const groups=new Map<string,CampaignLine>();
 for(const row of lines.slice(head+1)){
  const id=String(row[sku]??'').trim();if(!id||/^(всего|итого|total|bcero)$/i.test(id))continue;
  const expense=number(row[cost]??'');if(expense===null)continue;if(!/^\d{5,25}$/.test(id)){if((expense??0)>0)throw Error('Non-SKU advertising row with positive expense');continue;}
  const raw=String(row[dateCol]??'').trim();const ru=raw.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);let day=ru?`${ru[3]}-${ru[2]}-${ru[1]}`:/^\d{4}-\d{2}-\d{2}$/.test(raw)?raw:null;
  const values=Object.fromEntries(Object.entries(cols).map(([k,col])=>[k,col<0?null:number(row[col]??'')])) as Omit<MetricTotals,'expense'>;
  if(expense===null&&!Object.values(values).some(x=>x!==null&&x>0))continue;
  if(!day&&from!==to&&expense===0&&Object.values(values).every(x=>x===0))continue;
  if(!day&&from!==to)throw Error('CSV_NO_DAILY_DATE: report must be split by day');day=day??from;if(day<from||day>to)throw Error('Advertising CSV contains date outside requested window');
  for(const k of ['views','clicks','carts','orders'] as const)if(values[k]!==null&&!Number.isInteger(values[k]))throw Error('Не целое количество в рекламном отчёте');
  const key=day+'|'+id,old=groups.get(key),next={sku:id,day,expense:expense??0,...values};
  groups.set(key,old?{sku:id,day,...sumCampaignMetrics([old,next])}:next);
 }return [...groups.values()];
}

/** Consistent observed-day totals; unknown source columns stay unknown. */
export function observedCampaignMetrics<T extends MetricTotals<number|null> & {available:boolean}>(rows:T[]){const known=rows.filter(x=>x.available);return campaignMetrics(known.length?sumCampaignMetrics(known):{expense:0,views:null,clicks:null,carts:null,orders:null,revenue:null});}


// Only the documented campaign-level product report, not arbitrary SKU
// rows. If the provider shape is unknown, fail closed and keep discovery
// pending (or use the existing campaign list fallback).
export function productCampaignReportIds(input:unknown,day?:string,trace?:Record<string,string|number>):string[]{
 const keep=new Set<string>(),active=new Set<string>(),missing=new Set<number>();
 let dateConflict=false;
 const dimensions=[
  ["expense","spend","moneyspent","money spent","расход","расход руб","расход с ндс руб","расход р с ндс","расход руб с ндс","расход р"],
  ["views","impressions","показы"],["clicks","клики"],
  ["tocart","to cart","carts","в корзину","добавления в корзину"],
  ["orders","заказы","заказы шт","продано товаров","заказано товаров"],["sales","revenue","выручка","выручка руб","выручка р","продажи в продвижении руб","продажи руб","сумма заказов руб"]
 ];
 const observe=(id:string,fields:[string,unknown][])=>{
  if(!day){keep.add(id);return;}
  const seen=new Set<number>();
  let nonzero=false,wrongDay=false;
  for(const [key,v] of fields){
   const k=norm(key);
   if(["date","day","дата"].includes(k)&&v!==day){wrongDay=true;dateConflict=true;keep.add(id);}
   const i=dimensions.findIndex(names=>names.includes(k));
   if(i<0&&!/^(model|модел)|заказы модели|продажи модели/.test(k))continue;
   if(v!==0&&!(typeof v==="string"&&/^0+(?:[.,]0+)?$/.test(v.trim()))){
    keep.add(id);
    if(i>=0&&(typeof v==="number"||typeof v==="string")&&/^\d+(?:[.,]\d+)?$/.test(String(v).trim())&&Number(String(v).replace(",","."))>0)nonzero=true;
   }
   if(i>=0)seen.add(i);
  }
  if(nonzero&&!wrongDay)active.add(id);
  if(seen.size!==dimensions.length){
    keep.add(id);
    dimensions.forEach((_,i)=>{if(!seen.has(i))missing.add(i);});
  }
 };
 const selected=(ids:Set<string>)=>{
  // Never publish an empty day from a discovery report alone.
  const result=keep.size?[...ids].filter(id=>keep.has(id)):[...ids];
  if(trace){
    trace.product_total=ids.size;trace.product_zero_skipped=ids.size-result.length;
    trace.product_active=active.size;trace.product_unknown=keep.size-active.size;
    trace.product_zero=ids.size-keep.size;
    trace.product_missing=[...missing].map(i=>["расходы","показы","клики","корзины","заказы","выручка"][i]).join(", ");
    trace.product_date_conflict=Number(dateConflict);
  }
  return result;
 };
 const validId=(x:unknown)=>typeof x==="string"&&/^\d{4,20}$/.test(x)||typeof x==="number"&&Number.isSafeInteger(x)&&x>=1000;
 const parseCsvIds=(value:string):string[]=>{
  const rows=csv(value.replace(/^\uFEFF/,''));
  const keys=['id кампании','идентификатор кампании','номер кампании','campaign id','campaignid','id рекламной кампании'];
  const index=(row:string[])=>{
   const h=row.map(norm);
   if(h.some(x=>['sku','озон sku','код sku','product id','артикул'].includes(x)))return -1;
   const explicit=h.findIndex(x=>keys.includes(x));
   if(explicit>=0)return explicit;
   return h.some(x=>['название кампании','campaign name','campaign title','кампания','название рекламной кампании'].includes(x))?h.indexOf('id'):-1;
  };
  const header=rows.slice(0,20).findIndex(row=>index(row)>=0);
  if(header<0)return [];
  const col=index(rows[header]),ids=new Set<string>();
  for(const row of rows.slice(header+1)){
   const id=row[col]??'';
   if(!id&&row.every(x=>!x))continue;
   if(/^(итого|всего|total)$/i.test(id))continue;
   if(!validId(id))return [];
   ids.add(String(id));
   observe(String(id),rows[header].map((key,i)=>[key,row[i]]));
  }
  return selected(ids);
 };
 let value=input;
 for(let depth=0;depth<6;depth++){
  if(typeof value==="string"){
   const s=value.trim();
   if(s.startsWith('[')||s.startsWith('{')){try{value=JSON.parse(s);continue;}catch{return [];}}
   return parseCsvIds(s);
  }
  if(Array.isArray(value)){
   const ids=new Set<string>();
   if(value.length>10000)return [];
   for(const item of value){
    if(!item||typeof item!=="object"||Array.isArray(item))return [];
    const row=item as Record<string,unknown>;
    // Never use an ordinary product or SKU identifier as a campaign.
    if(row.sku!=null||row.nmId!=null||row.productId!=null)return [];
    const id=row.campaignId??row.campaign_id??row.campaignID??row['ID кампании']??row['Идентификатор кампании']??
     (row.title!=null||row.name!=null||row.campaignName!=null||row.campaignTitle!=null||row['Название кампании']!=null?row.id:undefined);
    if(!validId(id))return [];
    ids.add(String(id));
    observe(String(id),Object.entries(row));
   }
   return selected(ids);
  }
  if(!value||typeof value!=="object")return [];
  const obj=value as Record<string,unknown>;
  if(obj.error||obj.errors||obj.next||obj.hasNext===true||obj.has_next===true)return [];
  const candidates=['rows','list','data','report','result','items','campaigns','content'].filter(k=>obj[k]!=null&&typeof obj[k]!=="number");
  if(candidates.length!==1)return [];
  value=obj[candidates[0]];
 }
 return [];
}
