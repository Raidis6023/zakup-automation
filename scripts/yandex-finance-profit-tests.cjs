const fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
}).outputText,file);
const assert=require('node:assert/strict');
const {financialReport}=require('../lib/yandex/finance-profit');
const {orderQuantities}=require('../lib/yandex/finance-orders');
const {financeSchemes}=require('../lib/yandex/finance-schemes');
const inc=(article,day,qty=1)=>({source:'income',sheet:'orders',row:1,article,name:article,orderId:article+day,orderDate:day,serviceDate:'',status:'Доставлен покупателю',quantity:qty,price:10000,amount:10000*qty,allocation:'sku'});
const exp={...inc('A','2026-10-01'),source:'expense',sheet:'Буст продаж, оплата за продажи',serviceDate:'2026-10-02',amount:1000};
const order=(article,day,qty)=>({order_id:article+day,item_id:'1',article,name:article,order_date:day,quantity:qty,status:'DELIVERED',fulfillment:'fby'});
const listing=[{offer_id:'A',master_code:'000AAA',name:'A'},{offer_id:'B',master_code:'000AAA',name:'B'}];
const rates=[{master_code:'000AAA',valid_from:'2026-10-01',cost_cents:2000,mayak_cents:300,version:1},{master_code:'000AAA',valid_from:'2026-10-15',cost_cents:4000,mayak_cents:500,version:1}];
let r=financialReport([inc('A','2026-10-01'),inc('A','2026-10-16'),exp],'2026-10-01','2026-10-26',rates,listing,[order('A','2026-10-01',2),order('A','2026-10-16',3)],true);
assert.equal(r.rows[0].cogs,6000);assert.equal(r.rows[0].mayak,2100);assert.equal(r.rows[0].orders,5);assert.equal(r.rows[0].result,10900);assert.equal(r.rows[0].drr,.05);assert.equal(r.rows[0].roas,10.9);assert.equal(r.rows[0].profitPerUnit,5450);
assert.equal(r.rows[0].details.reduce((s,d)=>s+d.amount,0),r.rows[0].result);
// In-transit value uses each order's actual realization price, not catalogue prices.
const pending={...order('A','2026-10-02',3),status:'DELIVERY',in_transit_quantity:2,realization_total_cents:45000};
let transit=financialReport([inc('A','2026-10-01'),exp],'2026-10-01','2026-10-26',rates,listing,[pending],true).rows[0];
assert.equal(transit.inTransit,2);assert.equal(transit.transitRevenue,40000);assert.equal(transit.transitDrr,.025);
const invoicePrice={...inc('A','2026-10-02'),status:'В пути',price:12000};
transit=financialReport([inc('A','2026-10-01'),invoicePrice,exp],'2026-10-01','2026-10-26',rates,listing,[pending],true).rows[0];
assert.equal(transit.transitRevenue,34000); // N takes priority over the raw total.
transit=financialReport([inc('A','2026-10-01')],'2026-10-01','2026-10-26',rates,listing,[{...pending,realization_total_cents:null}],true).rows[0];
assert.equal(transit.transitRevenue,null);assert.equal(transit.transitDrr,null);
transit=financialReport([inc('A','2026-10-01')],'2026-10-01','2026-10-26',rates,listing,[],true).rows[0];
assert.equal(transit.transitRevenue,10000);assert.equal(transit.transitDrr,0);
const parsed=orderQuantities({orders:[{orderId:7,creationDate:'2026-10-02',status:'PICKUP',items:[{id:1,offerId:'A',count:3,prices:{payment:{value:200,currencyId:'RUR'},cashback:{value:20,currencyId:'RUR'},subsidy:{value:80,currencyId:'RUR'}},itemStatuses:[{status:'SHIPPED',count:1},{status:'DELIVERED_TO_BUYER',count:1},{status:'REJECTED',count:1}]}]}]})[0];
assert.equal(parsed.in_transit_quantity,1);assert.equal(parsed.realization_total_cents,30000);
// Prices are already a total for three units, so one pending unit is 100 RUB.
assert.equal(financialReport([],'2026-10-01','2026-10-26',rates,listing,[parsed],true).rows[0].transitRevenue,10000);
r=financialReport([inc('A','2026-10-01')],'2026-10-01','2026-10-10',rates,listing,[order('A','2026-10-01',2)],true);assert.equal(r.rows[0].cogs,2000);assert.equal(r.rows[0].mayak,600);
r=financialReport([inc('A','2026-10-01'),inc('B','2026-10-01')],'2026-10-01','2026-10-26',rates,listing,[order('A','2026-10-01',1),order('B','2026-10-01',2)],true);assert.equal(r.totals.cogs,4000);assert.equal(r.totals.mayak,900);
r=financialReport([inc('C','2026-10-01')],'2026-10-01','2026-10-26',rates,listing,[order('C','2026-10-01',1)],true);assert.equal(r.rows[0].result,null);assert.equal(r.totals.result,null);
r=financialReport([inc('C','2026-10-01')],'2026-10-01','2026-10-26',[{master_code:null,article:'C',valid_from:'2026-10-01',cost_cents:0,mayak_cents:0,version:1}],[],[order('C','2026-10-01',1)],true);assert.equal(r.rows[0].result,10000);
r=financialReport([inc('A','2026-10-01')],'2026-10-01','2026-10-26',rates,listing,[],false);assert.equal(r.rows[0].orders,null);assert.equal(r.rows[0].mayak,null);
r=financialReport([{...inc('A','2026-10-01'),status:'Отменён',quantity:null}],'2026-10-01','2026-10-26',rates,listing,[order('A','2026-10-01',3)],true);assert.equal(r.rows[0].mayak,900);assert.equal(r.rows[0].cogs,0);
const raw={orders:[{orderId:1,creationDate:'2026-10-01T01:00:00+03:00',status:'CANCELLED',items:[{id:11,offerId:'A',offerName:'A',count:3}]}]};assert.equal(orderQuantities(raw)[0].quantity,3);assert.throws(()=>orderQuantities({orders:[{...raw.orders[0],items:[{id:1,offerId:'A',count:-1}]}]}));
console.log('PASS: date-versioned tariffs, COGS, ordered-unit Mayak, shared ENOT, missing/zero rates, article fallback, DRR/ROAS, detail reconciliation, raw quantities and transit value/DRR');

{
 const day='2026-10-01',end='2026-10-02';
 const fby={...order('A',day,6),order_id:'1',realization_total_cents:45001};
 const fbs={...order('A',end,4),order_id:'2',fulfillment:'fbs',realization_total_cents:37255};
 const cancelled={...fbs,order_id:'3',quantity:2,status:'CANCELLED_BEFORE_PROCESSING'};
 const orders=[fby,{...fby},fbs,cancelled,order('B','2026-09-30',8)];
 const lines=[
  {...inc('A',day,4),orderId:'1'},
  {...inc('A',day),orderId:'1',status:'Невыкуп'},
  {...inc('A',end,2),orderId:'3',status:'Отменён'},
  {...inc('B',end),orderId:'4',status:'Отменён'},
  {...exp,orderId:'2'},
  {...exp,orderId:'',article:'',allocation:'common',sheet:'Реклама на Маркете',amount:1234}
 ];
 const models=new Map([['1','fby'],['2','fbs'],['3','fbs'],['4','fby']]);
 const opts={from:day,to:end,lines,orders,models,rates,listings:listing,returns:[],managers:new Map([['000AAA','Test']]),
  report:financialReport(lines,day,end,rates,listing,orders,true),daily:[{day,orders:6},{day:end,orders:6}]};
 const full=financeSchemes(opts);
 assert.equal(full.warning,'');
 const {fbo:x,fbs:y}=full.schemes;
 assert.deepEqual([x.orders,x.cancelled,x.amount,y.orders,y.cancelled,y.amount],[6,2,450.01,6,2,372.55]);
 assert.equal(x.sheet.rows.find(r=>r.article==='B').cancelled,1);
 assert.match(x.sheet.note,/Реклама на Маркете 12,34/);
 for(const group of [x,y]){
  const sum=k=>group.sheet.rows.reduce((s,r)=>s+r[k],0);
  assert.equal(group.orders,sum('orders'));assert.equal(group.cancelled,sum('cancelled'));
  assert.equal(group.amount,sum('orderAmount'));
  assert.equal(sum('packing'),group===x?0:80);assert.equal(sum('mayak'),group===x?18:0);
  assert.equal(sum('advertising'),group===x?0:10);
  assert.equal(sum('buyouts'),group===x?4:0);assert.equal(sum('revenue'),group===x?400:0);
  assert.equal(sum('cogs'),group===x?80:0);assert.equal(sum('profit'),group===x?302:-90);
  assert.ok(group.sheet.rows.every(r=>r.manager==='Test'));
 }
 assert.equal(opts.report.totals.result,(302-90)*100-1234);
 const noPrices=financeSchemes({...opts,orders:orders.map(o=>o.order_id==='2'?{...o,realization_total_cents:null}:o)});
 assert.equal(noPrices.schemes.fbs.amount,null);
 const partial=financeSchemes({...opts,report:financialReport(lines,day,end,rates,listing,[],false)});
 assert.equal(partial.schemes.fbs.orders,null);assert.equal(partial.schemes.fbo.amount,null);
 const unknown=financeSchemes({...opts,models:new Map([['1','fby']])});
 assert.match(unknown.warning,/неизвестна схема/);assert.equal(unknown.schemes.fbs.orders,null);
 const mismatch=financeSchemes({...opts,daily:[{day,orders:5},{day:end,orders:7}]});
 assert.match(mismatch.warning,/Сверка/);assert.equal(mismatch.schemes.fbo.orders,null);
 const other=financeSchemes({...opts,models:new Map([...models,['2','other']])});
 assert.equal(other.schemes.fbs.orders,2);assert.match(other.warning,/других схем/);
 console.log('PASS: business orders, both schemes, shared SKU, amount, cancellations, charges and incomplete coverage');
}
