import * as XLSX from 'xlsx';
import {inflateRawSync} from 'node:zlib';
import {sumCampaignMetrics,type MetricTotals} from '../ozon/campaign-metrics';
export type PromotionKind='sales'|'shows';
export type PromotionParseCode='MISSING_COLUMNS'|'INVALID_NUMBER'|'MISSING_EXPENSE'|'NONINTEGER_COUNT'|'INVALID_ARCHIVE'|'INVALID_JSON'|'INVALID_WORKBOOK';
export class PromotionParseError extends Error{format:'JSON'|'XLSX'|null=null;constructor(readonly code:PromotionParseCode,readonly field:string|null=null,readonly row:number|null=null){super(code==='MISSING_COLUMNS'?'Не найдены товарные колонки рекламного отчёта ЯМ':code);this.name='PromotionParseError';}}
const norm=(x:unknown)=>String(x??'').toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function numeric(v:unknown,field:string|null=null,row:number|null=null):number|null{if(v===undefined||v===null||v===''||v==='—'||v==='-')return null;const n=Number(String(v).replace(/\s/g,'').replace(',','.'));if(!Number.isFinite(n)||n<0)throw new PromotionParseError('INVALID_NUMBER',field,row);return n;}
export function parsePromotionWorkbook(book:XLSX.WorkBook,kind:PromotionKind){
 const result=new Map<string,MetricTotals>();let recognized=false;
 for(const name of book.SheetNames){const rows=XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name],{header:1,defval:null});
 const header=rows.findIndex(row=>row.some(v=>['ваш sku','offer id','shop sku'].includes(norm(v))));if(header<0)continue;
 const h=rows[header].map(norm),col=(...names:string[])=>h.findIndex(s=>names.some(n=>s===n||s.startsWith(n+' '))),sku=col('ваш sku','offer id','shop sku');
 const keys=kind==='sales'?{expense:col('billed amount','расходы на буст'),views:col('shows with fee','показы товара с бустом'),clicks:col('clicks vendor with fee','клики по товару с бустом'),carts:col('clicks cpa with fee','добавления в корзину товаров с бустом'),orders:col('order items with fee','заказанные товары с бустом'),revenue:col('orders gvm delivered with fee','выручка с бустом')}:{expense:col('cost','расчетные расходы на буст'),views:col('shows','показы товаров с бустом'),clicks:col('clicks','клики по товарам с бустом'),carts:col('cart addition','добавления в корзину с бустом'),orders:col('ordered count','заказанные товары с бустом'),revenue:col('ordered amount','выручка с бустом')};
 if(keys.expense<0||keys.views<0||keys.clicks<0)continue;recognized=true;
 for(const [index,row] of rows.slice(header+1).entries()){const line=header+index+2;const offer=String(row[sku]??'').trim();if(!offer||/^(итого|всего|total)$/i.test(offer))continue;
 const values=Object.fromEntries(Object.entries(keys).map(([k,i])=>[k,i<0?null:numeric(row[i],k,line)])) as unknown as MetricTotals;
 if(values.expense===null)throw new PromotionParseError('MISSING_EXPENSE','expense',line);for(const k of ['views','clicks','carts','orders'] as const)if(values[k]!==null&&!Number.isInteger(values[k]))throw new PromotionParseError('NONINTEGER_COUNT',k,line);
 result.set(offer,result.has(offer)?sumCampaignMetrics([result.get(offer)!,values]):values);
 }
 }
 if(!recognized)throw new PromotionParseError('MISSING_COLUMNS');return [...result].map(([offer_id,values])=>({offer_id,...values}));
}

// Extract only the documented offers member from a bounded ZIP. No filesystem
// extraction, arbitrary paths, ZIP64 or unbounded inflation.
const MAX_REPORT=40*1024*1024;
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0});
function crc32(bytes:Buffer){let c=0xffffffff;for(const byte of bytes)c=(c>>>8)^crcTable[(c^byte)&255];return (c^0xffffffff)>>>0;}
function offersJson(zip:Buffer):unknown{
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
   if(name!=='business_shows_boost_consolidated_offers.json')continue;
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
export function parseShowsJson(input:unknown){
 // The provider returns a JSON file for the offers sheet. Accept the array,
 // or a documented data/rows container with an array, not arbitrary objects.
 const wrapper=input&&typeof input==='object'?input as Record<string,unknown>:{};
 const rows=Array.isArray(input)?input:Array.isArray(wrapper.rows)?wrapper.rows:Array.isArray(wrapper.data)?wrapper.data:null;
 if(!rows)throw new PromotionParseError('INVALID_JSON');
 const totals=new Map<string,MetricTotals>();
 for(const [index,value] of rows.entries()){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new PromotionParseError('INVALID_JSON',null,index+1);
  const x=value as Record<string,unknown>,offer=typeof x.offerId==='string'?x.offerId.trim():'';
  if(!offer||!Object.hasOwn(x,'cost')||!Object.hasOwn(x,'shows')||!Object.hasOwn(x,'clicks'))throw new PromotionParseError('MISSING_COLUMNS',null,index+1);
  const values={expense:numeric(x.cost,'expense',index+1),views:numeric(x.shows,'views',index+1),clicks:numeric(x.clicks,'clicks',index+1),carts:numeric(x.cartAddition,'carts',index+1),orders:numeric(x.orderedCount,'orders',index+1),revenue:numeric(x.orderedAmount,'revenue',index+1)};
  if(values.expense===null)throw new PromotionParseError('MISSING_EXPENSE','expense',index+1);
  for(const key of ['views','clicks','carts','orders'] as const)if(values[key]!==null&&!Number.isInteger(values[key]))throw new PromotionParseError('NONINTEGER_COUNT',key,index+1);
  const metric=values as MetricTotals;
  totals.set(offer,totals.has(offer)?sumCampaignMetrics([totals.get(offer)!,metric]):metric);
 }
 return [...totals].map(([offer_id,values])=>({offer_id,...values}));
}
export function parsePromotionFile(bytes:Buffer,kind:PromotionKind){
 // XLSX is itself ZIP. Distinguish via the exact expected JSON member.
 const json=kind==='shows'&&bytes.length>=4&&bytes.readUInt32LE(0)===0x04034b50&&bytes.includes(Buffer.from('business_shows_boost_consolidated_offers.json'));
 try{return json?parseShowsJson(offersJson(bytes)):parsePromotionWorkbook(XLSX.read(bytes,{type:'buffer'}),kind);}
 catch(e){const failure=e instanceof PromotionParseError?e:new PromotionParseError(json?'INVALID_ARCHIVE':'INVALID_WORKBOOK');failure.format=json?'JSON':'XLSX';throw failure;}
}
