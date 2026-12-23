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
  // Both December provider workbooks declare dimension ref="A1" on
  // every worksheet although their XML contains thousands of actual cells.
  // SheetJS otherwise trusts the dimension and sheet_to_json silently
  // ignores the data outside it. Read the actual sparse cell bounds.
  const w=XLSX.read(bytes,{type:'buffer',nodim:true});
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
   // Preserve physical Excel addresses even when the real first populated
   // row/column is not A1. The recalculated end comes from nodim above.
   const end=s['!ref']?XLSX.utils.decode_range(s['!ref']).e:null;
   if(!end)return [];
   const a=XLSX.utils.sheet_to_json<unknown[]>(s,{header:1,raw:true,defval:null,
    range:{s:{r:0,c:0},e:end},blankrows:true});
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


type HeaderRole={field:Field;pattern:RegExp;legacy:string};
const businessRole:HeaderRole={field:'business_id',pattern:/^id бизнес[- ]аккаунта$/,legacy:'A'};
const orderRole=(legacy:string):HeaderRole=>({field:'order_id',pattern:/^номер заказа(?: или отгрузки)?$/,legacy});
const skuRole=(legacy:string):HeaderRole=>({field:'sku',pattern:/^ваш sku$/,legacy});
const nameRole=(legacy:string):HeaderRole=>({field:'name',pattern:/^название товара(?: или (?:услуги|тип грузоместа))?$/,legacy});
const orderDateRole=(legacy:string):HeaderRole=>({field:'order_date',pattern:/^дата создания заказа(?: или возврата)?$/,legacy});
const serviceDateRole=(legacy:string):HeaderRole=>({field:'service_date',pattern:/^дата (?:и время )?оказания услуги$/,legacy});
const costRole=(legacy:string,label:string):HeaderRole=>{
 // Preserve the established monetary role. A final service cost must not
 // replace a tariff or postpayment, and a base cost must not replace a final cost.
 const pattern=label==='Тариф за шт.'
  ?/^тариф за шт\.(?: или ставка продавца за отзыв)?(?:\s*,\s*₽|\s*\(₽\))?$/
  :label==='Постоплата'?/^постоплата(?:\s*,\s*₽|\s*\(₽\))?$/
  :/^стоимость услуги(?:\s*,\s*₽|\s*\(₽\))?$/;
 return {field:'cost',pattern,legacy};
};
const matchingCols=(r:Cells,pattern:RegExp)=>Object.entries(r).filter(([col,value])=>/^[A-Z]{1,3}$/.test(col)&&pattern.test(normalizedHeader(value))).map(([col])=>col);
function resolveHeader(rs:Cells[],sheet:string,workbook:WorkbookKind,anchor:HeaderRole,roles:HeaderRole[]){
 // All roles must belong to one physical header row. Never combine columns
 // from the summary, grouped captions, a second table or arbitrary data rows.
 const headers=rs.map((r,i)=>({r,i})).filter(({r})=>matchingCols(r,anchor.pattern).length>0);
 const complete=headers.filter(({r})=>roles.every(role=>matchingCols(r,role.pattern).length===1));
 if(complete.length!==1){
  const first=headers.length===1?headers[0].r:undefined;
  const issue=first?roles.find(role=>matchingCols(first,role.pattern).length!==1)??anchor:anchor;
  const duplicate=complete.length>1||!!first&&matchingCols(first,issue.pattern).length>1||headers.length>1;
  return fail('Изменена структура листа «'+sheet+'»: не подтверждён столбец '+issue.field,
   {code:duplicate?'AMBIGUOUS_HEADER':'MISSING_HEADER',workbook,sheet,field:issue.field,column:issue.legacy,row:first?rowNumber(first):undefined});
 }
 const {r,i:start}=complete[0],columns:Partial<Record<Field,string>>={};
 for(const role of roles)columns[role.field]=matchingCols(r,role.pattern)[0];
 // A single cell cannot fill two different roles.
 if(new Set(Object.values(columns)).size!==roles.length)return fail('Неоднозначные поля листа «'+sheet+'»',
  {code:'AMBIGUOUS_HEADER',workbook,sheet,row:rowNumber(r),field:anchor.field,column:anchor.legacy});
 return {start,columns};
}
// These layouts are grounded in the December services workbook. Keep the
// existing fixed-column reader for legacy sources absent from that workbook
// (paid storage, excess receipt, subscriptions), instead of guessing aliases.
const observedServiceSheets=new Set<string>([
 'Программа лояльности и отзывы','Буст продаж, оплата за показы','Товарные баннеры',
 'Буст продаж, оплата за продажи','Полки','Доставка покупателю','Доставка (средняя миля)',
 'Приём платежа','Перевод платежа','Поставка через транзитный склад',
 'Обработка заказов в СЦ или ПВЗ','Обработка заказов на складе','Хранение невыкупов и возвратов'
]);
// Read optional evidence only from the same header as the billed amount.
// A missing column or blank value must never become a zero or a discount.
function promotionColumns(header:Cells,sheet=''){
 const optional=(role:RegExp)=>{
  const columns=matchingCols(header,role);
  return columns.length===1?columns[0]:null;
 };
 const display=sheet==='Буст продаж, оплата за показы'||sheet==='Товарные баннеры';
 const campaign=display?optional(/^номер кампании$/):null;
 const advertiser=display?optional(/^id рекламодателя$/):null;
 const joint=display?optional(/^скидка за участие в совместных акциях(?:,? ₽)?$/):null;
 const paid=display?optional(/^оплата,? ₽$/):null;
 const gross=optional(/^стоимость услуги (?:без скидок(?: и наценок)?|до (?:вычета баллов|скидок))(?:,? ₽)?$/);
 const points=optional(/^(?:оплата баллами(?: маркета)?|списано баллов(?: маркета)?|скидка (?:за счет баллов|баллами)(?: маркета)?|уменьшение стоимости услуги за счет баллов)(?:,? ₽)?$/);
 const bonuses=optional(/^оплата бонусами(?:,? ₽)?$/);
 return (row:Cells)=>{
  const read=(col:string|null)=>{
   if(!col||row[col]==null||!String(row[col]).trim())return undefined;
   try{return cents(row[col]);}catch{return undefined;}
  };
  const scope=advertiser&&campaign?[text(row[advertiser]),text(row[campaign])]:[];
  return {...(scope.length&&scope.every(x=>/^[1-9]\d*$/.test(x))?{adScope:scope.join('/')} :{}),
   adJointDiscount:read(joint),adGross:read(gross??paid),adPoints:read(points),adBonuses:read(bonuses)};
 };
}
function serviceColumns(rs:Cells[],sheet:string,col:string,label:string,sku:string,order:string,created:string,service:string):PlacementColumns{
 const roles=[businessRole,costRole(col,label),serviceDateRole(service)];
 if(order)roles.push(orderRole(order));
 if(created)roles.push(orderDateRole(created));
 if(sku)roles.push(skuRole(sku),nameRole(XLSX.utils.encode_col(XLSX.utils.decode_col(sku)+1)));
 const {start,columns:c}=resolveHeader(rs,sheet,'services',businessRole,roles);
 return {start,business:c.business_id!,cost:c.cost!,service:c.service_date!,
  order:c.order_id??'',created:c.order_date??'',sku:c.sku??'',name:c.name??''};
}
function orderColumns(rs:Cells[]){
 const status:HeaderRole={field:'status',pattern:/^статус товара$/,legacy:'Y'};
 const roles=[status,orderRole('H'),skuRole('L'),nameRole('M'),
  {field:'order_date',pattern:/^дата оформления(?: заказа)?$/,legacy:'J'} as HeaderRole,
  {field:'price',pattern:/^ваша цена(?:\s*\(за шт\.\)|\s+за шт\.)(?:\s*,\s*₽)?$/,legacy:'N'} as HeaderRole,
  {field:'quantity',pattern:/^передано в доставку(?:\s*,\s*шт\.?)?$/,legacy:'V'} as HeaderRole];
 const {start,columns:c}=resolveHeader(rs,orderSheet,'orders',status,roles);
 return {start,order:c.order_id!,sku:c.sku!,name:c.name!,created:c.order_date!,price:c.price!,quantity:c.quantity!,status:c.status!};
}

export function parseOrderRows(orders:XLSX.WorkBook){
 const result:Line[]=[];const rs=rows(orders,orderSheet)[0],o=orderColumns(rs);
 const optional=(...labels:string[])=>{
  const found=Object.keys(rs[o.start]).filter(k=>labels.includes(normalizedHeader(rs[o.start][k])));
  return found.length===1?found[0]:undefined;
 };
 const business=optional('id бизнес-аккаунта'),shop=optional('id магазинов','id магазина'),model=optional('модели работы','модель работы');
 const shipment=optional('дата отгрузки');
 const delivered=optional('дата доставки заказа'),units=optional('доставлено или возвращено');
 const sheet=orders.Sheets[orders.SheetNames.find(n=>normalizedSheet(n)===normalizedSheet(orderSheet))!];
 const blank=(column:string,row:number)=>{
  const cell=sheet[column+row];
  return !cell||(!cell.f&&cell.t!=='e'&&!text(cell.v));
 };
 const orderDates=new Map<string,string>();
 for(const r of rs.slice(o.start+1)){
  const orderId=text(r[o.order]),article=text(r[o.sku]);if(!orderId||!article)continue;
  const row=rowNumber(r),d=date(r[o.created]),prev=orderDates.get(orderId);
  if(prev&&d&&prev!==d)return fail('Противоречивые даты заказа, строка '+row,{code:'CONFLICTING_ORDER_DATE',workbook:'orders',sheet:orderSheet,row,column:o.created,field:'order_date'});
  if(d)orderDates.set(orderId,d);
  const price=checkedCents(r[o.price],{workbook:'orders',sheet:orderSheet,row,column:o.price,field:'price'}),quantity=numeric(r[o.quantity]);
  if(quantity!==null&&quantity<0)return fail('Отрицательное количество, строка '+row,{code:'NEGATIVE_QUANTITY',workbook:'orders',sheet:orderSheet,row,column:o.quantity,field:'quantity'});
  const shipmentDate=shipment?date(r[shipment]):'';
  const deliveryDate=delivered?date(r[delivered]):'';
  const deliveredUnits=units?numeric(r[units]):null;
  const program=model?text(r[model]).toUpperCase():'';
  const reportProgram=program==='FBY'||program==='FBS'?program:undefined;
  // numeric() also returns null for invalid input. Only an actual empty
  // transfer cell in a cancellation row qualifies for the packing policy.
  const blankTransfer=reportProgram==='FBS'&&/^отмен[её]н$/i.test(text(r[o.status]))&&
   blank(o.quantity,row)&&!!delivered&&blank(delivered,row);
  result.push({...(business?{reportBusiness:text(r[business])}:{}),...(shop?{reportShop:text(r[shop])}:{}),
   ...(blankTransfer?{blankTransfer:true}:{}),
   ...(reportProgram?{reportProgram}:{}),...(shipmentDate?{shipmentDate}:{}),...(deliveryDate?{deliveryDate}:{}),...(deliveredUnits!=null?{deliveredUnits}:{}),source:'income',sheet:orderSheet,row,article,name:text(r[o.name]),orderId,orderDate:d,serviceDate:'',status:text(r[o.status]),quantity,price,amount:quantity===null?0:Math.round(price*quantity),allocation:'sku'});
 }
 // W can be split between a delivered line and a return line. Keep
 // the already removed quantity with the proof even across month boundaries.
 const returned=new Map<string,number>();
 const position=(l:Line)=>JSON.stringify([l.orderId,l.article,l.orderDate]);
 for(const l of result)if(/^возврат(?: |$)/i.test(l.status.trim())&&Number.isSafeInteger(l.deliveredUnits)&&l.deliveredUnits!>0){
  returned.set(position(l),(returned.get(position(l))??0)+l.deliveredUnits!);
 }
 for(const l of result){
  const count=returned.get(position(l));
  if(count&&l.deliveredUnits&&l.quantity===count+l.deliveredUnits&&l.status.trim().toLowerCase()==='доставлен покупателю')
   l.excludedUnits=count;
 }
 return {result,orderDates};
}

export function parseWorkbooks(services:XLSX.WorkBook,orders:XLSX.WorkBook,onMissing?:(missing:string[])=>void):Line[]{
 const missing:string[]=[];
 const {result,orderDates}=parseOrderRows(orders);
 for(const [sheet,col,label,sku,order,created,service,allocation] of rules){
  for(const sr of rows(services,sheet,sheet!==placementSheet,missing)){
   if(!sr.length){
    if(sheet===placementSheet)return fail('Пустой обязательный лист «'+sheet+'»',{code:'MISSING_CONTENT',workbook:'services',sheet});
    continue;
   }
   const layout=sheet===placementSheet?placementColumns(sr):observedServiceSheets.has(sheet)?serviceColumns(sr,sheet,col,label,sku,order,created,service):null;
   const start=layout?.start??header(sr,col,label,sheet,'services','cost');
   const business=layout?.business??'A',cost=layout?.cost??col,skuColumn=layout?.sku??sku,
    orderColumn=layout?.order??order,createdColumn=layout?.created??created,serviceColumn=layout?.service??service,
    nameColumn=layout?.name??(sku?XLSX.utils.encode_col(XLSX.utils.decode_col(sku)+1):'');
   const promotion=layout&&/^(Буст продаж, оплата за (показы|продажи)|Товарные баннеры|Полки)$/.test(sheet)
    ?promotionColumns(sr[start],sheet):null;
   for(const r of sr.slice(start+1)){
    if(!numeric(r[business])||r[cost]===null||r[cost]===undefined||r[cost]==='')continue;
    const row=rowNumber(r),orderId=orderColumn?text(r[orderColumn]):'';
    const orderDate=orderDates.get(orderId)||(createdColumn?date(r[createdColumn]):'');
    const article=skuColumn?text(r[skuColumn]):'';
    const name=nameColumn?text(r[nameColumn]):'';
    result.push({...(promotion?.(r)??{}),source:'expense',sheet,row,article,name,orderId,orderDate,serviceDate:date(r[serviceColumn]),status:'',quantity:null,price:0,amount:checkedCents(r[cost],{workbook:'services',sheet,row,column:cost,field:sheet===placementSheet?'base_placement':'cost'}),allocation});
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
