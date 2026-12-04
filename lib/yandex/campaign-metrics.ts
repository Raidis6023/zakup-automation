import * as XLSX from 'xlsx';
import {inflateRawSync} from 'node:zlib';
import {sumCampaignMetrics,type MetricTotals} from '../ozon/campaign-metrics';
export type PromotionKind='sales'|'shows';
export type PromotionParseCode='MISSING_COLUMNS'|'INVALID_NUMBER'|'MISSING_EXPENSE'|'NONINTEGER_COUNT'|'INVALID_ARCHIVE'|'INVALID_JSON'|'INVALID_WORKBOOK';
export class PromotionParseError extends Error{format:'JSON'|'XLSX'|null=null;constructor(readonly code:PromotionParseCode,readonly field:string|null=null,readonly row:number|null=null,readonly offerId:string|null=null){super(code==='MISSING_COLUMNS'?'Не найдены товарные колонки рекламного отчёта ЯМ':code);this.name='PromotionParseError';}}
const norm=(x:unknown)=>String(x??'').toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function numeric(v:unknown,field:string|null=null,row:number|null=null):number|null{if(v===undefined||v===null||['','—','-','–'].includes(String(v).trim()))return null;const n=Number(String(v).replace(/\s/g,'').replace(',','.'));if(!Number.isFinite(n)||n<0)throw new PromotionParseError('INVALID_NUMBER',field,row);return n;}
type PromotionMetrics=MetricTotals<number|null>;
type PartialIssues={missing:PromotionParseError[];offers:Set<string>;keepMissingExpense:boolean};

function recordOffer(totals:Map<string,PromotionMetrics>,offer:string,values:PromotionMetrics,line:number,partial?:PartialIssues){
 if(values.expense===null){
  const issue=new PromotionParseError('MISSING_EXPENSE','expense',line,offer);
  if(!partial)throw issue;
  partial.missing.push(issue);
  partial.offers.add(offer);
  if(!partial.keepMissingExpense)return;
 }
 for(const field of ['views','clicks','carts','orders'] as const){
  if(values[field]!==null&&!Number.isInteger(values[field]))throw new PromotionParseError('NONINTEGER_COUNT',field,line);
 }
 const existing=totals.get(offer);
 totals.set(offer,existing?sumCampaignMetrics([existing,values]):values);
}

function offerRows(totals:Map<string,PromotionMetrics>,partial?:PartialIssues){
 return [...totals].filter(([id])=>partial?.keepMissingExpense||!partial?.offers.has(id))
  .map(([offer_id,metrics])=>({offer_id,...metrics}));
}
export function parsePromotionWorkbook(book:XLSX.WorkBook,kind:PromotionKind,partial?:PartialIssues){
 const result=new Map<string,PromotionMetrics>();let recognized=false;
 for(const name of book.SheetNames){const rows=XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name],{header:1,defval:null});
 const header=rows.findIndex(row=>row.some(v=>['ваш sku','offer id','shop sku'].includes(norm(v))));if(header<0)continue;
 const h=rows[header].map(norm),col=(...names:string[])=>h.findIndex(s=>names.some(n=>s===n||s.startsWith(n+' '))),sku=col('ваш sku','offer id','shop sku');
 const keys=kind==='sales'?{expense:col('billed amount','расходы на буст'),views:col('shows with fee','показы товара с бустом'),clicks:col('clicks vendor with fee','клики по товару с бустом'),carts:col('clicks cpa with fee','добавления в корзину товаров с бустом'),orders:col('order items with fee','заказанные товары с бустом'),revenue:col('orders gvm delivered with fee','выручка с бустом')}:{expense:col('cost','расчетные расходы на буст'),views:col('shows','показы товаров с бустом'),clicks:col('clicks','клики по товарам с бустом'),carts:col('cart addition','добавления в корзину с бустом'),orders:col('ordered count','заказанные товары с бустом'),revenue:col('ordered amount','выручка с бустом')};
 if(keys.expense<0||keys.views<0||keys.clicks<0)continue;recognized=true;
 const start=XLSX.utils.decode_range(book.Sheets[name]['!ref']??'A1').s;
 for(const [index,row] of rows.slice(header+1).entries()){const line=start.r+header+index+2;const offer=String(row[sku]??'').trim();if(!offer||/^(итого|всего|total)$/i.test(offer))continue;
 const values=Object.fromEntries(Object.entries(keys).map(([field,i])=>{
  if(i<0)return [field,null];
  // SheetJS may present an Excel error or a formula without a cached value
  // as a blank. Only a genuinely unavailable amount can finish with a warning.
  if(partial?.keepMissingExpense){
   const cell=book.Sheets[name][XLSX.utils.encode_cell({r:line-1,c:start.c+i})];
   if(cell?.t==='e'||(cell?.f&&cell.v==null))throw new PromotionParseError('INVALID_NUMBER',field,line);
  }
  return [field,numeric(row[i],field,line)];
 })) as unknown as PromotionMetrics;
 recordOffer(result,offer,values,line,partial);
 }
 }
 if(!recognized)throw new PromotionParseError('MISSING_COLUMNS');return offerRows(result,partial);
}

// Extract only the documented offers member from a bounded ZIP. No filesystem
// extraction, arbitrary paths, ZIP64 or unbounded inflation.
const MAX_REPORT=40*1024*1024;
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0});
function crc32(bytes:Buffer){let c=0xffffffff;for(const byte of bytes)c=(c>>>8)^crcTable[(c^byte)&255];return (c^0xffffffff)>>>0;}
function offersJson(zip:Buffer,member='business_shows_boost_consolidated_offers.json'):unknown{
 try{
  let end=-1;for(let i=zip.length-22;i>=Math.max(0,zip.length-65557);i--)if(zip.readUInt32LE(i)===0x06054b50&&i+22+zip.readUInt16LE(i+20)===zip.length){end=i;break;}
  if(end<0||zip.readUInt16LE(end+4)!==0||zip.readUInt16LE(end+6)!==0)throw Error();
  const count=zip.readUInt16LE(end+10),size=zip.readUInt32LE(end+12),start=zip.readUInt32LE(end+16);
  if(count>100||start+size>end)throw Error();
  let pos=start,found:Buffer|null=null;
  for(let i=0;i<count;i++){
   if(pos+46>end||zip.readUInt32LE(pos)!==0x02014b50)throw Error();
   const flags=zip.readUInt16LE(pos+8),method=zip.readUInt16LE(pos+10),crc=zip.readUInt32LE(pos+16),compressed=zip.readUInt32LE(pos+20),expanded=zip.readUInt32LE(pos+24),n=zip.readUInt16LE(pos+28),extra=zip.readUInt16LE(pos+30),comment=zip.readUInt16LE(pos+32),offset=zip.readUInt32LE(pos+42);
   const next=pos+46+n+extra+comment;if(next>start+size)throw Error();
   const name=zip.subarray(pos+46,pos+46+n).toString('utf8').split('/').pop();pos=next;
   if(name!==member)continue;
   if(found||flags&1||expanded>MAX_REPORT||compressed>MAX_REPORT||offset+30>start||zip.readUInt32LE(offset)!==0x04034b50)throw Error();
   const data=offset+30+zip.readUInt16LE(offset+26)+zip.readUInt16LE(offset+28);
   if(data+compressed>start)throw Error();
   const bytes=zip.subarray(data,data+compressed);
   found=method===0?bytes:method===8?inflateRawSync(bytes,{maxOutputLength:MAX_REPORT}):null;
   if(!found||found.length!==expanded||crc32(found)!==crc)throw Error();
  }
  if(!found)throw new PromotionParseError('MISSING_COLUMNS');
  try{return JSON.parse(found.toString('utf8').replace(/^\uFEFF/,''));}catch{throw new PromotionParseError('INVALID_JSON');}
 }catch(e){if(e instanceof PromotionParseError)throw e;throw new PromotionParseError('INVALID_ARCHIVE');}
}
export function parseShowsJson(input:unknown,partial?:PartialIssues){
 // The provider returns a JSON file for the offers sheet. Accept the array,
 // or a documented data/rows container with an array, not arbitrary objects.
 const wrapper=input&&typeof input==='object'?input as Record<string,unknown>:{};
 const rows=Array.isArray(input)?input:Array.isArray(wrapper.rows)?wrapper.rows:Array.isArray(wrapper.data)?wrapper.data:null;
 if(!rows)throw new PromotionParseError('INVALID_JSON');
 // A report with no cost field anywhere cannot verify the provider schema.
 if(partial?.keepMissingExpense&&rows.length&&!rows.some(row=>row&&typeof row==='object'&&Object.hasOwn(row,'cost')))
  throw new PromotionParseError('MISSING_COLUMNS');
 const totals=new Map<string,PromotionMetrics>();
 for(const [index,value] of rows.entries()){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new PromotionParseError('INVALID_JSON',null,index+1);
  const x=value as Record<string,unknown>,offer=typeof x.offerId==='string'?x.offerId.trim():'';
  if(!offer||(!partial&&!Object.hasOwn(x,'cost'))||!Object.hasOwn(x,'shows')||!Object.hasOwn(x,'clicks'))throw new PromotionParseError('MISSING_COLUMNS',null,index+1);
  const values={expense:numeric(x.cost,'expense',index+1),views:numeric(x.shows,'views',index+1),clicks:numeric(x.clicks,'clicks',index+1),carts:numeric(x.cartAddition,'carts',index+1),orders:numeric(x.orderedCount,'orders',index+1),revenue:numeric(x.orderedAmount,'revenue',index+1)};
  recordOffer(totals,offer,values,index+1,partial);
 }
 return offerRows(totals,partial);
}
export function parsePromotionFile(bytes:Buffer,kind:PromotionKind){
 // XLSX is itself ZIP. Distinguish via the exact expected JSON member.
 const json=kind==='shows'&&bytes.length>=4&&bytes.readUInt32LE(0)===0x04034b50&&bytes.includes(Buffer.from('business_shows_boost_consolidated_offers.json'));
 try{return json?parseShowsJson(offersJson(bytes)):parsePromotionWorkbook(XLSX.read(bytes,{type:'buffer'}),kind);}
 catch(e){const failure=e instanceof PromotionParseError?e:new PromotionParseError(json?'INVALID_ARCHIVE':'INVALID_WORKBOOK');failure.format=json?'JSON':'XLSX';throw failure;}
}

// Amounts at the campaign level are not SKU expenses. Compare only; never
// allocate actual campaign charges to a missing SKU by guesswork.
export function compareCampaignCosts(input:unknown){
 const x=input&&typeof input==='object'?input as Record<string,unknown>:{};
 const rows=Array.isArray(input)?input:Array.isArray(x.rows)?x.rows:Array.isArray(x.data)?x.data:null;
 if(!rows)return null;
 let estimated=0,actual=0;
 for(const row of rows){
  if(!row||typeof row!=='object')return null;
  const r=row as Record<string,unknown>;
  if(typeof r.cost!=='number'||typeof r.realCost!=='number'||!Number.isFinite(r.cost)||!Number.isFinite(r.realCost))return null;
  estimated+=r.cost;actual+=r.realCost;
 }
 return {estimated,actual,difference:actual-estimated,rows:rows.length};
}
export function parsePromotionPartial(bytes:Buffer,kind:PromotionKind,scheduled=false){
 const json=kind==='shows'&&bytes.length>=4&&bytes.readUInt32LE(0)===0x04034b50&&bytes.includes(Buffer.from('business_shows_boost_consolidated_offers.json'));
 const format=json?'JSON':'XLSX';
 const issues:PartialIssues={missing:[],offers:new Set(),keepMissingExpense:scheduled&&kind==='shows'};
 try{
  const book=json?null:XLSX.read(bytes,{type:'buffer'});
  const rows=json?parseShowsJson(offersJson(bytes),issues):parsePromotionWorkbook(book!,kind,issues);
  let costs:ReturnType<typeof compareCampaignCosts>=null;
  if(kind==='shows'){
   try{
    if(json)costs=compareCampaignCosts(offersJson(bytes,'business_shows_boost_consolidated_campaigns.json'));
    else for(const name of book!.SheetNames){
     const grid=XLSX.utils.sheet_to_json<unknown[]>(book!.Sheets[name],{header:1,defval:null});
     const h=grid.findIndex(r=>r.some(v=>norm(v)==='id кампании')&&r.some(v=>norm(v).startsWith('фактические расходы')));
     if(h<0)continue;
     const head=grid[h].map(norm),id=head.indexOf('id кампании'),cost=head.findIndex(v=>v.startsWith('расчетные расходы')),real=head.findIndex(v=>v.startsWith('фактические расходы'));
     if(cost<0||real<0)continue;
     costs=compareCampaignCosts(grid.slice(h+1).filter(r=>r[id]!=null&&/^\d+$/.test(String(r[id]))).map(r=>({cost:numeric(r[cost]),realCost:numeric(r[real])})));break;
    }
   }catch{/* Optional comparison cannot invalidate the offers report. */}
  }
  for(const issue of issues.missing)issue.format=format;
  return {rows,issues:issues.missing,missingOffers:issues.offers.size,costs,format};
 }catch(e){const failure=e instanceof PromotionParseError?e:new PromotionParseError(json?'INVALID_ARCHIVE':'INVALID_WORKBOOK');failure.format=format;throw failure;}
}

export function bookedPromotionCost(lines:unknown[],day:string,kind:PromotionKind){
 const sheet=kind==='shows'?'Буст продаж, оплата за показы':'Буст продаж, оплата за продажи';
 let cents=0,rows=0;
 for(const raw of lines){
  if(!raw||typeof raw!=='object')return null;
  const x=raw as Record<string,unknown>;
  if(x.source!=='expense'||x.sheet!==sheet||x.serviceDate!==day||typeof x.amount!=='number'||!Number.isSafeInteger(x.amount))return null;
  cents+=x.amount;rows++;
 }
 return rows&&Number.isSafeInteger(cents)?{amount:cents/100,rows}:null;
}
