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
