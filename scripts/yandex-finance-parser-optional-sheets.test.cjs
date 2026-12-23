const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const XLSX=require('xlsx');
require.extensions['.ts']=(module,filename)=>{
 const src=fs.readFileSync(filename,'utf8');
 const out=ts.transpileModule(src,{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,
  esModuleInterop:true
 }}).outputText;
 module._compile(out,filename);
};
const {parseWorkbooks,readFinanceWorkbook}=require('../lib/yandex/finance-parser.ts');
const sheet=(cells)=>{
 const s={};let end={r:0,c:0};
 for(const [a,v] of Object.entries(cells)){s[a]={t:typeof v==='number'?'n':'s',v};const p=XLSX.utils.decode_cell(a);end={r:Math.max(end.r,p.r),c:Math.max(end.c,p.c)};}
 s['!ref']=XLSX.utils.encode_range({s:{r:0,c:0},e:end});
 return s;
};
const orders={SheetNames:['Транзакции по заказам и товарам'],Sheets:{
 'Транзакции по заказам и товарам':sheet({
  Y1:'Статус товара',N1:'Ваша цена за шт.',V1:'Передано в доставку',
  H1:'Номер заказа',L1:'Ваш SKU',M1:'Название товара',
  J1:'Дата оформления',H2:'12345',J2:'2026-11-08',L2:'SKU1',
  M2:'Товар',N2:100,V2:1,Y2:'Доставлен покупателю'
 })
}};
const essential=sheet({
 A1:'ID бизнес-аккаунта',H1:'Номер заказа или отгрузки',I1:'Дата создания заказа',J1:'Ваш SKU',K1:'Название товара или услуги',AH1:'Дата и время оказания услуги',AJ1:'Стоимость услуги без скидок',
 A2:1,H2:'12345',I2:'2026-11-08',J2:'SKU1',K2:'Товар',
 AH2:'2026-11-08',AJ2:10
});
const services={SheetNames:['Размещение товаров и услуг'],Sheets:{
 'Размещение товаров и услуг':essential
}};
let missing=[];
let r=parseWorkbooks(services,orders,x=>missing=x);
assert.equal(r.filter(x=>x.source==='income').length,1);
assert.equal(r.filter(x=>x.source==='expense').length,1);
assert(missing.includes('Программа лояльности и отзывы'));
assert(missing.includes('Платное хранение с 01.09.26'));
assert(!missing.includes('Размещение товаров и услуг'));
assert.throws(()=>parseWorkbooks({SheetNames:[],Sheets:{}},orders),/Отсутствует обязательный лист/);
const wrong={...services,Sheets:{'Размещение товаров и услуг':sheet({AJ1:'Другая структура',A2:1})}};
assert.throws(()=>parseWorkbooks(wrong,orders),/Изменена структура/);
const storage=sheet({
 Z1:'Стоимость платного хранения',A2:1,I2:'SKU1',
 X2:'2026-11-08',Z2:12.5
});
const extra={SheetNames:[...services.SheetNames,'Платное хранение за период'],Sheets:{
 ...services.Sheets,'Платное хранение за период':storage
}};
missing=[];
r=parseWorkbooks(extra,orders,x=>missing=x);
assert.equal(r.filter(x=>x.sheet==='Платное хранение с 01.09.26').length,1);
assert(!missing.includes('Платное хранение с 01.09.26'));
assert.equal(r.find(x=>x.sheet==='Платное хранение с 01.09.26').amount,1250);
// The report may use any month in a paid-storage tab title.
const octoberName='Платное хранение с 01.10.2026';
const octoberSheet=sheet({Z1:'Стоимость платного хранения',A2:1,I2:'SKU1',X2:'2026-11-09',Z2:7.5});
const octoberServices={SheetNames:[...services.SheetNames,octoberName],Sheets:{
 ...services.Sheets,[octoberName]:octoberSheet
}};
missing=[];
r=parseWorkbooks(octoberServices,orders,x=>missing=x);
assert.equal(r.filter(x=>x.sheet==='Платное хранение с 01.09.26').length,1);
assert.equal(r.find(x=>x.sheet==='Платное хранение с 01.09.26').amount,750);
assert(!missing.includes('Платное хранение с 01.09.26'));
const novemberName='ПЛАТНОЕ ХРАНЕНИЕ (с 01.11.2026)';
const novemberSheet=sheet({Z1:'Стоимость платного хранения',A2:1,I2:'SKU1',X2:'2026-11-10',Z2:2.25});
const multipleStorage={SheetNames:[...octoberServices.SheetNames,novemberName],Sheets:{
 ...octoberServices.Sheets,[novemberName]:novemberSheet
}};
missing=[];
r=parseWorkbooks(multipleStorage,orders,x=>missing=x);
const stored=r.filter(x=>x.sheet==='Платное хранение с 01.09.26');
assert.equal(stored.length,2,'Two dated storage tabs must both be imported');
assert.equal(stored.reduce((sum,x)=>sum+x.amount,0),975);
assert(!missing.includes('Платное хранение с 01.09.26'));
console.log('PASS Yandex finance parser: optional sheets and storage titles independent of dates');


// Reproduce the actual December workbook header change with synthetic rows.
// Preserve the user's base-placement expense (not the discounted AY).
const modernHeaders={A5:'ID бизнес-аккаунта',H5:'Номер заказа или отгрузки',I5:'Тип заказа',
 J5:'Дата создания заказа',K5:'Ваш SKU',L5:'Название товара или услуги',
 AH5:'Стоимость услуги до мин. тарифа, ₽',AI5:'Дата и время оказания услуги',
 AJ5:'Дата формирования акта или УПД',AK5:'Стоимость услуги без скидок и наценок (AK = N * AD), ₽',
 AY5:'Стоимость услуги (AY = AK - AM + AS + AU - AV - AW - AX), ₽'};
const modernRows={A7:1,H7:'12345',I7:'Продажа физлицу',J7:'2026-11-08',K7:'SKU1',L7:'Товар',AH7:0,AI7:'2026-11-09 19:00:00',AJ7:'2026-11-30',AK7:10.25,AY7:3.5,
 A8:1,H8:'99999',I8:'Продажа физлицу',J8:'2026-11-07',K8:'SKU2',L8:'Товар 2',AI8:'2026-11-09',AJ8:'N/A',AK8:-2.75,AY8:-1.25};
function modern(cells={}){return {SheetNames:['Размещение товаров и услуг'],Sheets:{'Размещение товаров и услуг':sheet({...modernHeaders,...modernRows,...cells})}};}
const xlsx=w=>XLSX.write(w,{bookType:'xlsx',type:'buffer'});
const real=parseWorkbooks(readFinanceWorkbook(xlsx(modern()),'services'),readFinanceWorkbook(xlsx(orders),'orders'));
const exp=real.filter(x=>x.source==='expense');
assert.equal(exp.length,2);
assert.deepEqual(exp.map(({sheet,row,article,name,orderId,orderDate,serviceDate,amount,allocation})=>({sheet,row,article,name,orderId,orderDate,serviceDate,amount,allocation})),[
 {sheet:'Размещение товаров и услуг',row:7,article:'SKU1',name:'Товар',orderId:'12345',orderDate:'2026-11-08',serviceDate:'2026-11-09',amount:1025,allocation:'sku'},
 {sheet:'Размещение товаров и услуг',row:8,article:'SKU2',name:'Товар 2',orderId:'99999',orderDate:'2026-11-07',serviceDate:'2026-11-09',amount:-275,allocation:'sku'}]);
assert.equal(real.find(x=>x.source==='income').amount,10000,'N × V is unchanged');
// A further relocation of the cost column is accepted only with the full
// unique semantic header. Do not select the similarly named final cost.
const relocated=modern({AK5:'Другое поле',AK7:999,AK8:999,AZ5:modernHeaders.AK5,AZ7:10.25,AZ8:-2.75});
assert.deepEqual(parseWorkbooks(relocated,orders).filter(x=>x.source==='expense').map(x=>x.amount),[1025,-275]);
for(const [cells,code,field] of [
 [{AK5:'Стоимость услуги, ₽'},'MISSING_HEADER','base_placement'],
 [{AZ5:modernHeaders.AK5},'AMBIGUOUS_HEADER','base_placement'],
 [{K5:'Не SKU'},'MISSING_HEADER','sku'],
 [{AI5:'Дата формирования акта или УПД'},'MISSING_HEADER','service_date'],
 [{AK7:'ACMA:fixture-secret'},'INVALID_NUMBER','base_placement']]){
 assert.throws(()=>parseWorkbooks(modern(cells),orders),e=>{
  assert.equal(e.parseReason.code,code);assert.equal(e.parseReason.field,field);assert.equal(e.parseReason.sheet,'Размещение товаров и услуг');assert.equal(e.parseReason.workbook,'services');
  assert.ok(!e.message.includes('fixture-secret'));if(code==='INVALID_NUMBER'){assert.equal(e.parseReason.column,'AK');assert.equal(e.parseReason.row,7);}
  return true;
 });
}
assert.throws(()=>readFinanceWorkbook(Buffer.from('<html>error</html>'),'orders'),e=>e.parseReason.code==='INVALID_WORKBOOK'&&e.parseReason.workbook==='orders');
console.log('PASS Yandex December placement headers: old and shifted layout, unique role mapping, pre-discount base, signed expenses, strict schema and typed XLSX errors');


// Reproduce every detailed services tab observed in the December 12.11–09.12
// workbook. Data, orders and SKUs below are synthetic; no production files,
// identifiers or financial amounts belong in the repository.
const serviceLayouts=[
 ['Программа лояльности и отзывы','P','Тариф за шт. или ставка продавца за отзыв','U','Дата и время оказания услуги','I','J','H','',''],
 ['Буст продаж, оплата за показы','T','Стоимость услуги, ₽','R','Дата оказания услуги','','','','',''],
 ['Товарные баннеры','S','Стоимость услуги, ₽','Q','Дата оказания услуги','','','','',''],
 ['Буст продаж, оплата за продажи','Q','Постоплата, ₽','T','Дата оказания услуги','I','J','H','',''],
 ['Полки','U','Стоимость услуги, ₽','S','Дата оказания услуги','','','','',''],
 ['Доставка покупателю','AK','Стоимость услуги, ₽','AI','Дата и время оказания услуги','J','K','H','I','Дата создания заказа'],
 ['Доставка (средняя миля)','Z','Тариф за шт.','AG','Дата и время оказания услуги','J','K','H','I','Дата создания заказа или возврата'],
 ['Приём платежа','P','Стоимость услуги, ₽','N','Дата и время оказания услуги','I','J','H','',''],
 ['Перевод платежа','R','Стоимость услуги, ₽','P','Дата и время оказания услуги','J','K','H','I','Дата создания заказа'],
 ['Поставка через транзитный склад','AB','Стоимость услуги, ₽','Z','Дата оказания услуги','','','','',''],
 ['Обработка заказов в СЦ или ПВЗ','Q','Стоимость услуги, ₽','O','Дата оказания услуги','','','H','I','Дата создания заказа'],
 ['Обработка заказов на складе','O','Стоимость услуги, ₽','M','Дата оказания услуги','','','H','I','Дата создания заказа'],
 ['Хранение невыкупов и возвратов','P','Стоимость услуги, ₽','N','Дата оказания услуги','','','I','','']
];
const makeService=(layout,shift=0,override={})=>{
 const [title,cost,label,service,serviceLabel,sku,name,order,created,createdLabel]=layout;
 const move=col=>XLSX.utils.encode_col(XLSX.utils.decode_col(col)+shift);
 const cols={A2:'ID бизнес-аккаунта',A3:1,[cost+'2']:label,[cost+'3']:12.34,[service+'2']:serviceLabel,[service+'3']:'2026-11-09'};
 if(sku){cols[sku+'2']='Ваш SKU';cols[sku+'3']='SKU1';cols[name+'2']=title==='Доставка покупателю'?'Название товара или тип грузоместа':'Название товара';cols[name+'3']='Товар';}
 if(order){cols[order+'2']='Номер заказа или отгрузки';cols[order+'3']='12345';}
 if(created){cols[created+'2']=createdLabel;cols[created+'3']='2026-11-08';}
 // Distractor amounts must never replace tariff/postpayment. The summary
 // and the final amount do not share the selected monetary role.
 if(['Программа лояльности и отзывы','Буст продаж, оплата за продажи','Доставка (средняя миля)'].includes(title)){cols.BC2='Стоимость услуги, ₽';cols.BC3=987.65;}
 return sheet({...Object.fromEntries(Object.entries(cols).map(([k,v])=>[move(k.match(/^[A-Z]+/)[0])+k.match(/\d+$/)[0],v])),...override});
};
function fullServices(shift=0){
 const wb=modern();
 wb.SheetNames.push('Сводка',...serviceLayouts.map(x=>x[0]));
 wb.Sheets['Сводка']=sheet({A1:'Итого',B1:99999999});
 for(const l of serviceLayouts)wb.Sheets[l[0]]=makeService(l,shift);
 return wb;
}
for(const shift of [0,2]){
 let absent=[];
 const parsed=parseWorkbooks(readFinanceWorkbook(xlsx(fullServices(shift)),'services'),readFinanceWorkbook(xlsx(orders),'orders'),m=>absent=m);
 for(const l of serviceLayouts){
  const line=parsed.find(x=>x.sheet===l[0]);assert.ok(line,l[0]);
  assert.equal(line.amount,1234,l[0]+' cost');assert.equal(line.serviceDate,'2026-11-09',l[0]+' service date');
  assert.equal(line.article,l[5]?'SKU1':'',l[0]+' SKU');assert.equal(line.orderId,l[7]?'12345':'',l[0]+' order');
  if(l[7])assert.equal(line.orderDate,'2026-11-08',l[0]+' date');
 }
 assert(!parsed.some(x=>x.sheet==='Сводка'),'summary never double-counts detail rows');
 for(const name of ['Полки','Обработка заказов в СЦ или ПВЗ','Хранение невыкупов и возвратов']){
  const l=parsed.find(x=>x.sheet===name);assert.equal(l.allocation,'common');assert.equal(l.article,'');assert(!absent.includes(name));
 }
 assert(absent.includes('Платное хранение с 01.09.26'));assert(absent.includes('Подписки'));
}
const shuffledOrders={SheetNames:['Сводка','Транзакции по заказам и товарам'],Sheets:{
 'Сводка':sheet({A1:'Итого',B1:99999}),
 'Транзакции по заказам и товарам':sheet({
  A7:'ID бизнес-аккаунта',D7:'Номер заказа',E7:'Ваш SKU',F7:'Название товара',G7:'Дата оформления',
  J7:'Ваша цена (за шт.), ₽',P7:'Передано в доставку',Q7:'Статус товара',
  N7:'Цена продажи (за шт.), ₽',W7:'Доставлено или возвращено',
  A9:1,D9:'12345',E9:'SKU1',F9:'Товар',G9:'2026-11-08',J9:150,P9:2,Q9:'Доставлен покупателю',N9:1,W9:99
 })
}};
const shifted=parseWorkbooks(fullServices(),shuffledOrders);
assert.equal(shifted.find(x=>x.source==='income').amount,30000,'use original price times handed-to-delivery quantity, not sale price or W');
for(const [override,code,field] of [
 [{U2:'Стоимость услуги до скидок, ₽'},'MISSING_HEADER','cost'],
 [{AZ2:'Стоимость услуги, ₽'},'AMBIGUOUS_HEADER','cost'],
 [{S2:'Дата формирования акта или УПД'},'MISSING_HEADER','service_date'],
 [{U3:'ACMA:fixture-secret'},'INVALID_NUMBER','cost']
]){
 const w=fullServices();w.Sheets['Полки']=makeService(serviceLayouts.find(x=>x[0]==='Полки'),0,override);
 assert.throws(()=>parseWorkbooks(w,orders),e=>{
  assert.equal(e.parseReason.sheet,'Полки');assert.equal(e.parseReason.code,code);assert.equal(e.parseReason.field,field);assert.ok(!e.message.includes('fixture-secret'));return true;
 });
}
const {calculate}=require('../lib/yandex/finance.ts');
const {financialReport}=require('../lib/yandex/finance-profit.ts');
const newNames=new Set(['Полки','Обработка заказов в СЦ или ПВЗ','Хранение невыкупов и возвратов']);
const input=shifted.filter(x=>x.source==='income'||newNames.has(x.sheet));
const calculated=calculate(input,'2026-11-01','2026-11-30');
assert.equal(calculated.totals.income,30000);assert.equal(calculated.totals.expenses,3702);
assert.equal(calculated.totals.common,3702);assert.equal(calculated.totals.allocated,0);
assert.deepEqual(calculated.commonDetails['Полки'],[{date:'2026-11-09',amount:1234}]);
assert.equal(financialReport(input,'2026-11-01','2026-11-30',[],[],[],false).totals.advertising,1234,'campaign-wide shelves appear in overall advertising, not SKU spend');
console.log('PASS December Yandex XLSX: all observed detailed sheets, relocated semantic columns, existing monetary roles, separate new common expenses, no summary duplication');


// Reproduce the actual provider's broken OOXML dimensions, not merely a
// workbook whose in-memory cells were rearranged. Keep every sheetData cell.
function brokenDimensions(bytes){
 const zip=XLSX.CFB.read(bytes,{type:'buffer'});
 let changed=0;
 for(let i=0;i<zip.FullPaths.length;i++){
  if(!/\/xl\/worksheets\/sheet\d+\.xml$/.test(zip.FullPaths[i]))continue;
  const entry=zip.FileIndex[i],xml=Buffer.from(entry.content).toString('utf8');
  assert.match(xml,/<dimension\b[^>]*\bref="[^"]+"[^>]*\/>/);
  const updated=xml.replace(/<dimension\b[^>]*\bref="[^"]+"[^>]*\/>/,'<dimension ref="A1"/>');
  entry.content=Buffer.from(updated,'utf8');entry.size=entry.content.length;changed++;
 }
 assert.ok(changed>0,'must alter actual worksheet XML entries');
 return XLSX.CFB.write(zip,{type:'buffer',fileType:'zip'});
}
const brokenServiceBytes=brokenDimensions(xlsx(fullServices()));
const brokenOrderBytes=brokenDimensions(xlsx(shuffledOrders));
const expectedRows=parseWorkbooks(fullServices(),shuffledOrders);
const repairedRows=parseWorkbooks(readFinanceWorkbook(brokenServiceBytes,'services'),readFinanceWorkbook(brokenOrderBytes,'orders'));
assert.deepEqual(repairedRows,expectedRows,'incorrect A1 declarations must not truncate rows or remap columns');
assert.equal(repairedRows.find(x=>x.source==='income').row,9);
assert.equal(repairedRows.find(x=>x.source==='income').amount,30000);
// Real populated ranges can start in a later column. The financial
// parser must keep A1 coordinates rather than shifting that first column.
const offsetOrders={SheetNames:['Транзакции по заказам и товарам'],Sheets:{
 'Транзакции по заказам и товарам':sheet({
  D7:'Номер заказа',E7:'Ваш SKU',F7:'Название товара',G7:'Дата оформления',
  J7:'Ваша цена (за шт.), ₽',P7:'Передано в доставку',Q7:'Статус товара',
  D9:'12345',E9:'SKU1',F9:'Товар',G9:'2026-11-08',J9:150,P9:2,Q9:'Доставлен покупателю'
 })
}};
offsetOrders.Sheets['Транзакции по заказам и товарам']['!ref']='D7:Q9';
const shiftedPhysical=parseWorkbooks(readFinanceWorkbook(brokenServiceBytes,'services'),readFinanceWorkbook(brokenDimensions(xlsx(offsetOrders)),'orders'));
const transaction=shiftedPhysical.find(x=>x.source==='income');
assert.equal(transaction.row,9);assert.equal(transaction.article,'SKU1');assert.equal(transaction.amount,30000);
console.log('PASS Yandex XLSX broken dimension A1: actual ZIP XML, all detail rows, physical coordinates and identical amounts');

{
 const {parseOrderRows}=require('../lib/yandex/finance-parser.ts');
 const {orderFacts}=require('../lib/yandex/report-evidence.ts');
 const tab=orders.SheetNames[0];
 const book={SheetNames:[tab],Sheets:{[tab]:sheet({
   A1:'ID бизнес-аккаунта',C1:'ID магазинов',D1:'Модели работы',
   H1:'Номер заказа',J1:'Дата оформления',L1:'Ваш SKU',M1:'Название товара',
   N1:'Ваша цена за шт.',V1:'Передано в доставку',W1:'Доставлено или возвращено',
   X1:'Дата доставки заказа',Y1:'Статус товара',AC1:'Дата отгрузки',
   A2:333,C2:88,D2:'FBS',H2:'12345',J2:'2026-11-08',L2:'SKU1',M2:'Товар',
   N2:100,V2:2,W2:1,AC2:'2026-11-10',X2:'2026-11-20',Y2:'Доставлен покупателю',
 })}};
 const {result}=parseOrderRows(book);
 assert.equal(result[0].deliveredUnits,1);
 assert.equal(result[0].reportShop,'88');
 assert.equal(result[0].shipmentDate,'2026-11-10');
 assert.deepEqual(orderFacts(result,'333','2026-11-12','2026-12-09').programs,[{order_id:'12345',program:'FBS'}]);
 assert.equal(orderFacts(result,'333','2026-12-01','2026-12-09').programs.length,0);
 const {packingEvidence}=require('../lib/yandex/report-evidence.ts');
 const {financialReport}=require('../lib/yandex/finance-profit.ts');
 const order={order_id:"12345",article:"SKU1",item_id:"1",quantity:2,order_date:"2026-11-08",fulfillment:"fbs",status:"CANCELLED_UNKNOWN"};
 const check=(changes={},modify={})=>{
  const s={...book.Sheets[tab],Y2:{t:"s",v:"Отменён"},W2:{t:"n",v:2}};
  delete s.V2;delete s.X2;
  Object.assign(s,changes);
  const rows=parseOrderRows({SheetNames:[tab],Sheets:{[tab]:s}}).result;
  const {facts}=orderFacts(rows,"333","2026-11-01","2026-11-30");
  const stored=JSON.parse(JSON.stringify(facts));
  return packingEvidence([{...stored[0],...modify}],[order])("12345","SKU1");
 };
 const packingBasis=check();
 assert.equal(packingBasis,'cancellation-policy');
 assert.equal(check({Y2:{t:'s',v:'Отменен'},AC2:undefined}),'cancellation-policy');
 for(const change of [{V2:{t:'n',v:0}},{V2:{t:'s',v:'error'}},{V2:{t:'e',v:7}},
  {W2:{t:'n',v:1}},{W2:undefined},{X2:{t:'s',v:'2026-11-13'}},{X1:undefined},
  {Y2:{t:'s',v:'Оформлен'}},{D2:{t:'s',v:'FBY'}},{C2:undefined}]){
  assert.equal(check(change),undefined);
 }
 for(const mod of [{v:2},{dated:true},{transferred:1},{day:'2026-11-02'}])assert.equal(check({},mod),undefined);
 const calc=orders=>financialReport([],'2026-11-01','2026-11-30',[],[],orders,true).rows[0];
 const resolved={...order,packingBasis};
 const charged=calc([resolved,resolved]);
 assert.equal(charged.packing,4000);
 assert.equal(charged.result,-4000);
 assert.match(charged.dataGaps.join(),/по правилу.*2 × 20/);
 assert.doesNotMatch(charged.dataGaps.join(),/подтверждена/);
 assert.equal(calc([{...resolved,status:'CANCELLED_BEFORE_PROCESSING'}]).packing,0);
 assert.equal(calc([{...resolved,status:'CANCELLED_IN_PROCESSING'}]).packing,0);
 assert.equal(calc([{...order,status:'CANCELLED_IN_DELIVERY'}]).packing,4000);
 assert.equal(calc([resolved,{...order,order_id:'999'}]).packing,null);
 assert.equal(calc([{...resolved,fulfillment:'fby'}]).packing,0);
 assert.equal(parseOrderRows(orders).result[0].reportProgram,undefined);
 book.Sheets[tab].B1={t:'s',v:'Модель работы'};
 assert.equal(parseOrderRows(book).result[0].reportProgram,undefined);
}
