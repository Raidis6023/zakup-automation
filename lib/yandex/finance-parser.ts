import * as XLSX from 'xlsx';
import {rules,date,numeric,cents,type Line} from './finance';

type Cells=Record<string,unknown>;
type WorkbookKind='services'|'orders';
type ParseCode='MISSING_SHEET'|'MISSING_CONTENT'|'MISSING_HEADER'|'AMBIGUOUS_HEADER'|'INVALID_NUMBER'|'INVALID_WORKBOOK'|'CONFLICTING_ORDER_DATE'|'NEGATIVE_QUANTITY'|'MISSING_SERVICE_DATE'|'UNKNOWN_PARSE_FAILURE';
type Field='business_id'|'base_placement'|'order_id'|'order_date'|'sku'|'name'|'service_date'|'cost'|'price'|'quantity'|'status';
type Issue={code:ParseCode;workbook:WorkbookKind;sheet?:string;column?:string;row?:number;field?:Field};
const orderSheet='Транзакции по заказам и товарам',placementSheet='Размещение товаров и услуг';
const text=(x:unknown)=>String(x??'').trim();
const normalizedSheet=(name:string)=>name.toLowerCase().replace(/ё/g,'е').replace(/[\u00a0\s]+/g,' ').trim();
const normalizedHeader=(value:unknown)=>normalizedSheet(text(value));
const rowNumber=(r:Cells)=>Number(r.__row);

export class FinanceParseError extends Error {
 constructor(message:string,readonly parseReason:Issue){super(message);this.name='FinanceParseError';}
}
function fail(message:string,issue:Issue):never{throw new FinanceParseError(message,issue);}

// Only real XLSX workbooks from the provider. SheetJS may interpret arbitrary
// text as a CSV workbook rather than throw; never accept an HTML/error body.
export function readFinanceWorkbook(bytes:Buffer,workbook:WorkbookKind):XLSX.WorkBook{
 try{
  if(bytes.length<4||bytes.readUInt32LE(0)!==0x04034b50)throw Error('Not XLSX');
  const w=XLSX.read(bytes,{type:'buffer'});
  if(!w||!Array.isArray(w.SheetNames)||!w.SheetNames.length||!w.Sheets)throw Error('No workbook');
  return w;
 }catch{ return fail('Не удалось прочитать XLSX ('+(workbook==='services'?'услуги':'заказы')+')',{code:'INVALID_WORKBOOK',workbook}); }
}

// Yandex can change the storage sheet's effective date (or punctuation).
// Match the type of service, never a particular date; read every matching tab.
const isPaidStorageSheet=(name:string)=>{
 const title=normalizedSheet(name).replace(/[()«»:—–]/g,' ').replace(/\s+/g,' ').trim();
 return /^(?:платное хранение|хранение товаров)(?:\s|$)/.test(title);
};
function rows(w:XLSX.WorkBook,name:string,optional=false,missing?:string[]):Cells[][]{
 const workbook:WorkbookKind=name===orderSheet?'orders':'services';
 const matches=name==='Платное хранение с 01.09.26'
  ? w.SheetNames.filter(isPaidStorageSheet)
  : w.SheetNames.filter(n=>normalizedSheet(n)===normalizedSheet(name));
 if(!matches.length){
  if(optional){missing?.push(name);return [];}
  return fail('Отсутствует обязательный лист «'+name+'»',{code:'MISSING_SHEET',workbook,sheet:name});
 }
 return matches.map(actual=>{
  const s=w.Sheets[actual];
  if(!s)return fail('Отсутствует содержимое листа «'+name+'»',{code:'MISSING_CONTENT',workbook,sheet:name});
  try{
   const a=XLSX.utils.sheet_to_json<unknown[]>(s,{header:1,raw:true,defval:null,range:0});
   return a.map((r,i)=>Object.fromEntries([['__row',i+1],...r.map((v,j)=>[XLSX.utils.encode_col(j),v])]));
  }catch{return fail('Не удалось прочитать лист «'+name+'»',{code:'INVALID_WORKBOOK',workbook,sheet:name});}
 });
}
function header(rs:Cells[],col:string,expected:string,sheet:string,workbook:WorkbookKind,field:Field){
 const n=rs.findIndex(r=>text(r[col]).startsWith(expected));
 if(n<0){
  const r=rs.find(r=>normalizedHeader(r.A)==='id бизнес-аккаунта');
  return fail('Изменена структура листа «'+sheet+'»: столбец '+col+', ожидается «'+expected+'»',
   {code:'MISSING_HEADER',workbook,sheet,column:col,row:r?rowNumber(r):undefined,field});
 }
 return n;
}
function checkedCents(value:unknown,issue:Omit<Issue,'code'>){
 try{return cents(value);}catch{return fail('Не числовая сумма: «'+issue.sheet+'», '+issue.column+issue.row,{...issue,code:'INVALID_NUMBER'});}
}

type PlacementColumns={business:string;cost:string;sku:string;order:string;created:string;service:string;name:string;start:number};
// Match roles, not letters or a guessed common offset. All roles must occur
// exactly once on the same business header row. The amount is the base
// placement cost BEFORE discounts/markups, never the final billed service.
function placementColumns(rs:Cells[]):PlacementColumns{
 const businessLabel=/^id бизнес[- ]аккаунта$/;
 const baseLabel=/^стоимость услуги без скидок(?: и наценок)?(?:\s*\(|\s*,|\s*$)/;
 const matching=(r:Cells,pattern:RegExp)=>Object.entries(r).filter(([col,v])=>/^[A-Z]{1,3}$/.test(col)&&pattern.test(normalizedHeader(v))).map(([col])=>col);
 const headers=rs.map((r,i)=>({r,i})).filter(({r})=>matching(r,businessLabel).length>0);
 const matches=headers.filter(({r})=>matching(r,baseLabel).length>0);
 if(matches.length!==1){
  const code=matches.length?'AMBIGUOUS_HEADER':'MISSING_HEADER';
  return fail('Изменена структура листа «'+placementSheet+'»: не подтверждён единственный заголовок стоимости услуги без скидок',
   {code,workbook:'services',sheet:placementSheet,row:headers.length===1?rowNumber(headers[0].r):undefined,column:'AJ',field:'base_placement'});
 }
 const {r,i:start}=matches[0];
 function unique(pattern:RegExp,field:Field,legacyColumn:string){
  const cols=matching(r,pattern);
  if(cols.length!==1)return fail('Изменена структура листа «'+placementSheet+'»: не подтверждён столбец '+field,
   {code:cols.length?'AMBIGUOUS_HEADER':'MISSING_HEADER',workbook:'services',sheet:placementSheet,row:rowNumber(r),column:cols[0]??legacyColumn,field});
  return cols[0];
 }
 const business=unique(businessLabel,'business_id','A');
 const cost=unique(baseLabel,'base_placement','AJ');
 const order=unique(/^номер заказа(?: или отгрузки)?$/,'order_id','H');
 const created=unique(/^дата создания заказа$/,'order_date','I');
 const sku=unique(/^ваш sku$/,'sku','J');
 const name=unique(/^название товара(?: или услуги)?$/,'name','K');
 const service=unique(/^дата (?:и время )?оказания услуги$/,'service_date','AH');
 return {business,cost,sku,order,created,service,name,start};
}

export function parseWorkbooks(services:XLSX.WorkBook,orders:XLSX.WorkBook,onMissing?:(missing:string[])=>void):Line[]{
 const missing:string[]=[];
 const result:Line[]=[];const rs=rows(orders,orderSheet)[0];const h=header(rs,'Y','Статус товара',orderSheet,'orders','status');
 for(const [col,expected,field] of [['N','Ваша цена','price'],['V','Передано в доставку','quantity'],['J','Дата оформления','order_date']] as const){
  if(!text(rs[h][col]).startsWith(expected))return fail('Изменена структура сводки заказов: '+col+', ожидается «'+expected+'»',
   {code:'MISSING_HEADER',workbook:'orders',sheet:orderSheet,row:rowNumber(rs[h]),column:col,field});
 }
 const orderDates=new Map<string,string>();
 for(const r of rs.slice(h+1)){
  const orderId=text(r.H),article=text(r.L);if(!orderId||!article)continue;
  const row=rowNumber(r),d=date(r.J),prev=orderDates.get(orderId);
  if(prev&&d&&prev!==d)return fail('Противоречивые даты заказа, строка '+row,{code:'CONFLICTING_ORDER_DATE',workbook:'orders',sheet:orderSheet,row,column:'J',field:'order_date'});
  if(d)orderDates.set(orderId,d);
  const price=checkedCents(r.N,{workbook:'orders',sheet:orderSheet,row,column:'N',field:'price'}),quantity=numeric(r.V);
  if(quantity!==null&&quantity<0)return fail('Отрицательное количество в V, строка '+row,{code:'NEGATIVE_QUANTITY',workbook:'orders',sheet:orderSheet,row,column:'V',field:'quantity'});
  result.push({source:'income',sheet:orderSheet,row,article,name:text(r.M),orderId,orderDate:d,serviceDate:'',status:text(r.Y),quantity,price,amount:quantity===null?0:Math.round(price*quantity),allocation:'sku'});
 }
 for(const [sheet,col,label,sku,order,created,service,allocation] of rules){
  for(const sr of rows(services,sheet,sheet!==placementSheet,missing)){
   if(!sr.length){
    if(sheet===placementSheet)return fail('Пустой обязательный лист «'+sheet+'»',{code:'MISSING_CONTENT',workbook:'services',sheet});
    continue;
   }
   const layout=sheet===placementSheet?placementColumns(sr):null;
   const start=layout?.start??header(sr,col,label,sheet,'services','cost');
   const business=layout?.business??'A',cost=layout?.cost??col,skuColumn=layout?.sku??sku,
    orderColumn=layout?.order??order,createdColumn=layout?.created??created,serviceColumn=layout?.service??service,
    nameColumn=layout?.name??(sku?XLSX.utils.encode_col(XLSX.utils.decode_col(sku)+1):'');
   for(const r of sr.slice(start+1)){
    if(!numeric(r[business])||r[cost]===null||r[cost]===undefined||r[cost]==='')continue;
    const row=rowNumber(r),orderId=orderColumn?text(r[orderColumn]):'';
    const orderDate=orderDates.get(orderId)||(createdColumn?date(r[createdColumn]):'');
    const article=skuColumn?text(r[skuColumn]):'';
    const name=nameColumn?text(r[nameColumn]):'';
    result.push({source:'expense',sheet,row,article,name,orderId,orderDate,serviceDate:date(r[serviceColumn]),status:'',quantity:null,price:0,amount:checkedCents(r[cost],{workbook:'services',sheet,row,column:cost,field:layout?'base_placement':'cost'}),allocation});
   }
  }
 }
 // Advertising billed for the whole campaign has no truthful SKU allocation.
 const marketingSheet='Реклама на Маркете';
 if(!services.SheetNames.some(n=>normalizedSheet(n)===normalizedSheet(marketingSheet)))
  missing.push(marketingSheet);
 if(services.SheetNames.some(n=>normalizedSheet(n)===normalizedSheet(marketingSheet))){
  const sr=rows(services,marketingSheet)[0];
  const findCol=(label:string):string|undefined=>{
   for(const r of sr.slice(0,30))for(const [col,value] of Object.entries(r))
    if(/^[A-Z]+$/.test(col)&&text(value)===label)return col;
   return undefined;
  };
  const costCol=findCol('Стоимость услуги'),dateCol=findCol('Дата оказания услуги');
  if(!costCol||!dateCol)return fail('Изменена структура листа «Реклама на Маркете»',{code:'MISSING_HEADER',workbook:'services',sheet:marketingSheet,field:!costCol?'cost':'service_date'});
  const start=sr.findIndex(r=>text(r[costCol])==='Стоимость услуги');
  for(const r of sr.slice(start+1)){
   if(!numeric(r.A)||r[costCol]===null||r[costCol]===undefined||r[costCol]==='')continue;
   const row=rowNumber(r),serviceDate=date(r[dateCol]);
   if(!serviceDate)return fail('Не указана дата услуги на листе «Реклама на Маркете», строка '+row,{code:'MISSING_SERVICE_DATE',workbook:'services',sheet:marketingSheet,row,column:dateCol,field:'service_date'});
   result.push({source:'expense',sheet:marketingSheet,row,article:'',name:'',orderId:'',orderDate:'',serviceDate,status:'',quantity:null,price:0,amount:checkedCents(r[costCol],{workbook:'services',sheet:marketingSheet,row,column:costCol,field:'cost'}),allocation:'common'});
  }
 }
 onMissing?.(missing);
 return result;
}
