export type CampaignLine={control?:{multiple?:boolean;total:number|null;net:number;gross:number;match:boolean;unclassified:number};gross?:number;adjustment?:number;bonus?:number;balanced?:boolean;sku:string;day:string;expense:number;views:number|null;clicks:number|null;carts:number|null;orders:number|null;revenue:number|null};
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
function csv(text:string,delimiter=';'){const out:string[][]=[];let row:string[]=[],cell='',quote=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quote&&text[i+1]==='"'){cell+='"';i++;}else quote=!quote;}else if(c===delimiter&&!quote){row.push(cell.trim());cell='';}else if((c==='\r'||c==='\n')&&!quote){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell.trim());if(row.some(Boolean))out.push(row);row=[];cell='';}else cell+=c;}if(quote)throw Error('Unterminated campaign CSV');row.push(cell.trim());if(row.some(Boolean))out.push(row);return out;}
const number=(s:string):number|null=>{const v=s.trim().replace(/[₽\s\u00a0]/g,'').replace(/(?:руб\.?|RUB)$/i,'').replace(',','.');if(!v||v==='-'||v==='—')return null;if(!/^\d+(?:\.\d+)?$/.test(v))throw Error('Некорректная метрика рекламного отчёта');return Number(v);};
export function campaignHeaders(text:string){return csv(text.replace(/^\uFEFF/,'')).slice(0,40).find(row=>{const h=row.map(norm);return h.some(x=>['sku','озон sku','код sku'].includes(x))&&h.some(x=>x.startsWith('расход')||['spend','expense'].includes(x));})??[];}
export function parseCampaignCSV(text:string,from:string,to:string,retainControl=false):CampaignLine[]{
 const lines=csv(text.replace(/^\uFEFF/,''));let head=-1,sku=-1,cost=-1;
 for(let i=0;i<Math.min(40,lines.length);i++){const a=lines[i].map(norm);sku=a.findIndex(x=>['sku','озон sku','код sku'].includes(x));cost=a.findIndex(x=>x.startsWith('расход')||['spend','expense'].includes(x));if(sku>=0&&cost>=0){head=i;break;}}
 if(head<0)throw Error('CSV does not contain SKU and advertising expense columns');
 const headers=lines[head].map(norm),find=(names:string[])=>headers.findIndex(s=>names.includes(s));
 const moneyHeaders=headers.map(h=>h.replace(/( (?:с ндс|руб|р|rub))+$/,''));
 const adjustment=moneyHeaders.findIndex(x=>/^(корректировка( бюджета| расхода)?( руб| р)?|budget adjustment|adjustment)$/.test(x));
 const bonus=moneyHeaders.findIndex(x=>/^(списано бонусов|оплачено бонусами|расход бонусов|бонусы списано|bonus spent|bonuses spent)( руб| р)?$/.test(x));
 const billed=moneyHeaders.findIndex(x=>/^(к оплате|фактический расход|расход после корректировки|net spend)( руб| р)?$/.test(x));
 const base=headers.findIndex(x=>/^(расход|расход до корректировки|валовый расход|gross spend|expense|spend)( (с ндс|руб|р))*$/.test(x));
 if(base>=0)cost=base;
 else if(cost===bonus||cost===billed||adjustment>=0||bonus>=0)throw Error('Неоднозначный расход CPC');
 const signed=(s:string)=>{const v=s.trim().replace(/^−/,'-');return (v.startsWith('-')?-1:1)*(number(v.replace(/^[+-]/,''))??0);};
 const totals=new Set<number>();
 let totalAdjustment=0,totalBonus=0;
 let campaignDelta=0,campaignCredit=0,unclassified=0,hasPaid=false;
 const cents=(n:number)=>Math.round(n*100);
 const label=(s:string)=>norm(s).replace(/[ceoab]/g,c=>({'c':'с','e':'е','o':'о','a':'а','b':'в'}[c]??c));

 const cols={views:find(['показы','views','impressions']),clicks:find(['клики','clicks']),carts:find(['в корзину','добавления в корзину','корзина','to cart','tocart']),orders:headers.findIndex(s=>s==='orders'||/^(заказы|заказано товаров|продано товаров|покупки)( |$)/.test(s)&&!s.includes('модел')),revenue:headers.findIndex(s=>s==='revenue'||/^(выручка|сумма заказов|заказано на сумму|продажи в продвижении|продажи р|продажи руб)( |$)/.test(s)&&!s.includes('модел'))};
 const dateCol=find(['дата','день','date','дата отчета','report date']);const groups=new Map<string,CampaignLine>();
 for(const row of lines.slice(head+1)){
  const id=String(row[sku]??'').trim();
  if(!/^\d{5,25}$/.test(id)){
   const labels=row.map(label);
   const summary=labels.some(x=>/^(итого|всего)( по кампании| за период)?$/.test(x))||row.some(x=>/^total:?$/i.test(x));
   const correction=labels.some(x=>/^корректировк[аи]( |$)/.test(x));
   const bonuses=labels.some(x=>/^(списано бонусов|оплачено бонусами|расход бонусов|бонусы списано)( |$)/.test(x));
   const raw=row[cost]??'';
   if(!raw&&!row[adjustment]&&!row[bonus]&&!row[billed])continue;
   if(summary&&!correction&&!bonuses){
    const value=number(raw);
    if(from===to){
     if(value!==null)totals.add(cents(value));
     const adj=signed(row[adjustment]??''),credit=-Math.abs(signed(row[bonus]??''));
     if((totalAdjustment&&adj&&cents(totalAdjustment)!==cents(adj))||
       (totalBonus&&credit&&cents(totalBonus)!==cents(credit)))throw Error('Conflicting CPC correction');
     totalAdjustment ||= adj;
     totalBonus ||= credit;
    }
    continue;
   }
   const amount=signed(raw);
   const adj=signed(row[adjustment]??''),credit=-Math.abs(signed(row[bonus]??''));
   if(!amount&&!adj&&!credit&&!number(row[billed]??''))continue;
   if(from!==to)throw Error('CSV_NO_DAILY_DATE: campaign control requires day');
   if(correction&&!bonuses&&!credit&&(!amount||!adj||amount===adj))campaignDelta+=amount||adj;
   else if(bonuses&&!correction&&!adj&&(!amount||!credit||-Math.abs(amount)===credit))campaignCredit-=Math.abs(amount||credit);
   else if(!label(id)&&amount<0&&!adj&&!credit)unclassified+=amount;
   else throw Error('Non-SKU advertising row with positive expense');
   continue;
  }
  const gross=number(row[cost]??'');
  const delta=signed(row[adjustment]??''),credit=-Math.abs(signed(row[bonus]??''));
  const paid=number(row[billed]??'');
  if(gross===null&&!delta&&!credit&&!paid){
   if(/^\d{5,25}$/.test(id)&&row.length<=cost)throw Error('Incomplete CPC row');
   continue;
  }
  if(paid!==null)hasPaid=true;
  const expense=paid??Math.round(((gross??0)+delta+credit)*10000)/10000;
  if(gross===null||expense<0||!Number.isFinite(expense))throw Error('Invalid CPC total');
  const raw=String(row[dateCol]??'').trim();const ru=raw.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);let day=ru?`${ru[3]}-${ru[2]}-${ru[1]}`:/^\d{4}-\d{2}-\d{2}$/.test(raw)?raw:null;
  if(raw&&!day)throw Error('Invalid CPC date');
  const values=Object.fromEntries(Object.entries(cols).map(([k,col])=>[k,col<0?null:number(row[col]??'')])) as Omit<MetricTotals,'expense'>;
  if(expense===null&&!Object.values(values).some(x=>x!==null&&x>0))continue;
  if(!day&&from!==to&&expense===0&&Object.values(values).every(x=>x===0))continue;
  if(!day&&from!==to)throw Error('CSV_NO_DAILY_DATE: report must be split by day');day=day??from;if(day<from||day>to)throw Error('Advertising CSV contains date outside requested window');
  for(const k of ['views','clicks','carts','orders'] as const)if(values[k]!==null&&!Number.isInteger(values[k]))throw Error('Не целое количество в рекламном отчёте');
  const key=day+'|'+id,old=groups.get(key),next={sku:id,day,expense:expense??0,...values};
  const group:CampaignLine=old?{sku:id,day,...sumCampaignMetrics([old,next])}:next;
  if(billed>=0||adjustment>=0||bonus>=0)group.gross=(old?.gross??0)+gross;
  if(adjustment>=0)group.adjustment=(old?.adjustment??0)+delta;
  if(bonus>=0)group.bonus=(old?.bonus??0)+credit;
  groups.set(key,group);
 }
 const parsed=[...groups.values()];
 // A campaign footer can repeat the line-level credit. Never deduct it twice.
 const gross=cents(parsed.reduce((n,x)=>n+(x.gross??x.expense),0));
 const net=cents(parsed.reduce((n,x)=>n+x.expense,0));
 const spread=(field:'adjustment'|'bonus',value:number)=>{
   const change=cents(value);
   if(!change)return;
   const existing=cents(parsed.reduce((n,x)=>n+(x[field]??0),0));
   if(existing===change)return;
   if(existing||!net||!parsed.length)throw Error('Conflicting CPC correction');
   const weights=parsed.map(x=>Math.max(0,Math.round((x.gross??x.expense)*10000)));
   const total=weights.reduce((a,b)=>a+b,0);
   if(!total)throw Error('Empty CPC weights');
   const parts=weights.map((w,i)=>({i,part:Math.floor(Math.abs(change)*w/total),rem:(Math.abs(change)*w)%total}));
   let left=Math.abs(change)-parts.reduce((n,x)=>n+x.part,0);
   parts.sort((a,b)=>b.rem-a.rem||parsed[a.i].sku.localeCompare(parsed[b.i].sku));
   for(const {i,part} of parts){
     const x=parsed[i],share=Math.sign(change)*(part+(left-- > 0?1:0))/100;
     x.gross??=x.expense;
     x[field]=share;
     if(!hasPaid)x.expense=Math.round((x.expense+share)*10000)/10000;
     if(x.expense<0)throw Error('Invalid CPC total');
   }
 };
 if((totalAdjustment&&campaignDelta&&cents(totalAdjustment)!==cents(campaignDelta))||
    (totalBonus&&campaignCredit&&cents(totalBonus)!==cents(campaignCredit)))throw Error('Conflicting CPC correction');
 spread('adjustment',campaignDelta||totalAdjustment);
 spread('bonus',campaignCredit||totalBonus);
 const actual=cents(parsed.reduce((n,x)=>n+x.expense,0));
 const match=[...totals].every(t=>t===gross||t===actual)&&!unclassified;
 if(!match&&(!retainControl||!parsed.length))throw Error('CPC total mismatch');
 if(parsed.length&&(totals.size||campaignDelta||campaignCredit||unclassified)){
   parsed[0].control={...(totals.size>1?{multiple:true}:{}),total:totals.size?[...totals].at(-1)!/100:null,net:actual/100,gross:gross/100,match,unclassified};
   if(match&&totals.size)for(const line of parsed)line.balanced=true;
 }
 return parsed;
}

/** Consistent observed-day totals; unknown source columns stay unknown. */
export function observedCampaignMetrics<T extends MetricTotals<number|null> & {available:boolean}>(rows:T[]){const known=rows.filter(x=>x.available);return campaignMetrics(known.length?sumCampaignMetrics(known):{expense:0,views:null,clicks:null,carts:null,orders:null,revenue:null});}


// Only the documented campaign-level product report, not arbitrary SKU
// rows. If the provider shape is unknown, fail closed and keep discovery
// pending (or use the existing campaign list fallback).
export function productCampaignReportIds(input:unknown,day?:string,trace?:Record<string,string|number>,money?:{kind:"expense"|"product";paid?:Set<string>;costs?:Map<string,number|null>}):string[]{
 const positive=new Set<string>(),unknownMoney=new Set<string>();
 const keep=new Set<string>(),active=new Set<string>(),missing=new Set<number>();
 let dateConflict=false;
 const dimensions=[
  ["expense","spend","spent","cost","moneyspentwithvat","moneyspent","money spent","расход","расход руб","расход с ндс руб","расход р с ндс","расход руб с ндс","расход р"],
  ["views","impressions","показы"],["clicks","клики"],
  ["tocart","to cart","carts","в корзину","добавления в корзину"],
  ["orders","заказы","заказы шт","продано товаров","заказано товаров"],["sales","revenue","ordersmoney","orders money","ordermoney","salesamount","sales amount","ordersamount","orders amount","ordersmoneyfrommodels","ordersmoneymodel","modelordersmoney","modelsmoney","models money","ordersmoneyfrommodel","ordersmoneyrub","soldamount","salesrub","продажи","продажи модели руб","выручка","выручка руб","выручка р","продажи в продвижении руб","продажи р","продажи с рекламы руб","сумма продаж руб","продажи руб","сумма заказов руб"]
 ];
 const observe=(id:string,fields:[string,unknown][])=>{
  if(!day){keep.add(id);return;}
  if(money){
   const costs=money.costs;
   let kopecks:number|null=null;
   let cost=false,sales=false,noOrders=false,paid=false,invalid=false;
   for(const [key,v] of fields){
    const k=norm(key);
    if(["date","day","дата","datefrom","dateto"].includes(k)){
     const raw=String(v).trim();
     const actual=raw.replace(/^(\d\d)\.(\d\d)\.(\d{4})$/,"$3-$2-$1");
     if(actual!==day&&!actual.startsWith(day+"T"))dateConflict=true;
    }
    const i=dimensions.findIndex(names=>names.includes(k));
    if(i!==0&&i!==5&&i!==4)continue;
    const raw=String(v??"").replace(/[\s₽]/g,"").replace(",",".");
    if(!/^-?\d+(?:\.\d+)?$/.test(raw)||!Number.isFinite(Number(raw))){
     if(i!==4&&raw!==""&&raw!=="—"&&raw!=="-")invalid=true;
     continue;
    }
    if(i===4){if(Number(raw)===0)noOrders=true;continue;}
    if(i===0){
     const amount=Number(raw)*100;
     if(cost||amount<0||!Number.isSafeInteger(Math.round(amount)))invalid=true;
     cost=true;kopecks=Math.round(amount);
    }else sales=true;
    if(Number(raw)>0)paid=true;
   }
   if(costs)costs.set(id,invalid||costs.has(id)?null:kopecks);
   if(paid)positive.add(id);
   else if(invalid||(!cost&&money.kind==="expense")||
     (money.kind==="product"&&!sales&&!noOrders))unknownMoney.add(id);
  }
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
  if(money){
   const unknown=[...unknownMoney].filter(id=>!positive.has(id)&&!money.paid?.has(id));
   if(trace){
    trace.money_positive=positive.size;
    trace.money_unknown=unknown.length;
    trace.money_valid=Number(!dateConflict&&!unknown.length&&ids.size>0);
   }
   return dateConflict||unknown.length?[]:[...positive];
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
     ((money?.kind==="expense"&&(row.moneySpent!=null||row.money_spent!=null||row.expense!=null||row.spend!=null))||row.title!=null||row.name!=null||row.campaignName!=null||row.campaignTitle!=null||row['Название кампании']!=null?row.id:undefined);
    if(!validId(id))return [];
    ids.add(String(id));
    observe(String(id),Object.entries(row));
   }
   return selected(ids);
  }
  if(!value||typeof value!=="object")return [];
  const obj=value as Record<string,unknown>;
  if(obj.error||obj.errors||obj.next||obj.hasNext===true||obj.has_next===true||obj.hasMore===true||obj.nextPageToken||obj.nextCursor)return [];
  const candidates=['rows','list','data','report','result','items','campaigns','content','expenses','statistics'].filter(k=>obj[k]!=null&&typeof obj[k]!=="number");
  if(candidates.length!==1)return [];
  if(money&&Array.isArray(obj[candidates[0]])&&Number(obj.totalCount??obj.total_count)>(obj[candidates[0]] as unknown[]).length)return [];
  value=obj[candidates[0]];
 }
 return [];
}

// Both expensive paths consume the same day-scoped money filter.
// A failed aggregate report is retried, never replaced by a catalog scan.
export async function dailyMoneySelection(day:string,request:(path:string)=>Promise<Response>,trace:Record<string,string|number>={},allowPartial=false){
 const query="?dateFrom="+day+"&dateTo="+day;
 // Follow only explicit continuation tokens, never arbitrary provider URLs.
 // Reject repeated pages and incomplete envelopes rather than publish a prefix.
 async function readPages(path:string){
  let raw=await (await request(path)).text();
  if(!raw.trim().startsWith("{"))return raw;
  const first=JSON.parse(raw);
  if(!first.nextPageToken&&!first.nextCursor)return raw;
  const key=["rows","list","campaigns","items","expenses","data"].find(k=>Array.isArray(first[k]));
  if(!key)return raw;
  const seen=new Set<string>(),rows=[...first[key]];
  let page=first;
  while(page.nextPageToken||page.nextCursor){
   const token=page.nextPageToken||page.nextCursor;
   if(typeof token!=="string"||seen.has(token)||seen.size>=100||rows.length>10000)return "";
   seen.add(token);
   page=await (await request(path+"&"+(page.nextPageToken?"pageToken":"cursor")+"="+encodeURIComponent(token))).json();
   if(!page||page.error||page.errors||!Array.isArray(page[key]))return "";
   rows.push(...page[key]);
  }
  if(page.hasNext||page.has_next||page.hasMore||Number(first.totalCount??first.total_count)>rows.length)return "";
  return JSON.stringify({[key]:rows});
 }
 const expense=await readPages("/api/client/statistics/expense/json"+query);
 const check:Record<string,string|number>={};
 const paid=productCampaignReportIds(expense,day,check,{kind:"expense"});
 trace.expense_rows=check.product_total??0;
 trace.expense_unknown=check.money_unknown??0;
 // Only the CPC importer can save provisional rows. UUID jobs still wait for
 // the expense ledger so a later publication cannot strand expense-only IDs.
 const provisional=!check.money_valid;
 if(provisional&&(!allowPartial||check.product_total||check.money_unknown))return null;
 trace.expense=paid.length;
 for(const suffix of ["/json",""]){
  const raw=await readPages("/api/client/statistics/campaign/product"+suffix+query);
  const product:Record<string,string|number>={};
  const costs=new Map<string,number|null>();
  const active=productCampaignReportIds(raw,day,product,{kind:"product",paid:new Set(paid),costs});
  trace.product_rows=product.product_total??0;
  trace.product_unresolved=product.money_unknown??0;
  if(!product.money_valid)continue;
  Object.assign(trace,product,{source:"money",product:product.product_total});
  return {ids:[...new Set([...paid,...active])],product:active,paid,raw,provisional,costs};
 }
 return null;
}

// Ozon exports either product rows or order rows. A model sale can have
// a different purchased SKU. Attribute the fee to the advertised product.
export function orderSpend(text:string){
 const source=text.replace(/^\uFEFF/,'');
 const skuKeys=['sku','озон sku','ozon sku','код sku','sku товара','sku ozon','sku заказанного товара','sku купленного товара','артикул ozon sku'];
 const promoted=['sku продвигаемого товара','sku рекламируемого товара','продвигаемый sku','promoted sku','advertised sku','promotedsku'];
 const clean=(v:string)=>norm(v).replace(/ (?:руб|р|рублей|rub|rur|российский рубль)$/u,'');
 for(const delimiter of [';','\t',',']){
   const lines=csv(source,delimiter);
   for(const [index,line] of lines.entries()){
     const keys=line.map(clean);
     const preferred=keys.some(k=>promoted.includes(k))?promoted:skuKeys;
     const sku=keys.findIndex(k=>preferred.includes(k));
     if(sku<0)continue;
     const explicit=(k:string)=>/^(?:расходы?|затраты|стоимость)(?: на)?(?: продвижени[ея])?(?: с)?(?: оплатой| оплата)? за заказ(?: выбранные товары)?$/.test(k)||['расход cpo','cpo расход','оплата за заказ','cpo expense'].includes(k);
     const target=keys.some(explicit)?explicit:(k:string)=>['расход','расходы','expense','расход на продвижение','сумма расхода','spend'].includes(k);
     const cost=keys.findIndex(target);
     if(cost<0)continue;
     if(keys.filter(target).length!==1||keys.filter(k=>preferred.includes(k)).length!==1)throw Error('CPO: неоднозначная сумма или SKU');
     const items=new Map<string,number>();
     for(const row of lines.slice(index+1)){
       const id=row[sku]??'';
       if(/^(итого|всего|total)[: ]*$/i.test(row[0])||/^(итого|всего|total)[: ]*$/i.test(id))continue;
       if(row.length<=cost)throw Error('CPO: неполная строка');
       const expense=number(row[cost]);
       if(!expense)continue;
       if(!/^\d{5,25}$/.test(id)||!Number.isFinite(expense))throw Error('CPO: расход без SKU');
       items.set(id,(items.get(id)??0)+expense);
     }
     return [...items].map(([sku,expense])=>({sku,expense}));
   }
 }
 throw Error('CPO: отсутствуют SKU или расход');
}
