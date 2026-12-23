const fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
}).outputText,file);
const assert=require('node:assert/strict');
const {calculate}=require('../lib/yandex/finance.ts');
const line={source:'income',sheet:'orders',row:1,article:'A',name:'A',orderId:'1',orderDate:'2026-10-01',serviceDate:'',status:'Доставлен покупателю',quantity:10,price:1000,amount:10000,allocation:'sku'};
const exp={...line,source:'expense',sheet:'Подписки',orderId:'',serviceDate:'2026-10-01',amount:699000,allocation:'subscription'};
let r=calculate([line,{...line,article:'B',quantity:990},exp],'2026-10-01','2026-10-26');assert.equal(r.rows.find(x=>x.article==='A').expenses['Подписки'],6990);assert.equal(r.totals.allocated,699000);
r=calculate([line,{...line,row:2,status:'Возврат принят',quantity:2},{...line,row:3,status:'Отменён',quantity:1},{...line,row:4,status:'Невыкуп отправлен',quantity:1}],'2026-10-01','2026-10-26');assert.equal(r.totals.income,10000);
assert.equal(r.totals.buyouts,10,'Status rows alone are not a confirmed refund');
const refund={order_id:'1',article:'A',quantity:4,return_id:'confirmed'};
r=calculate([line],'2026-10-01','2026-10-26',[refund,refund]);
assert.equal(r.totals.income,6000);assert.equal(r.totals.buyouts,6);
r=calculate([line,{...line,row:2,status:'Возврат принят',quantity:null}],'2026-10-01','2026-10-26');assert.equal(r.warnings.length,1);assert.equal(r.totals.income,10000);
r=calculate([{...line,orderDate:'2026-09-30'},{...exp,allocation:'sku',orderId:'old',orderDate:'2026-09-30'},{...exp,serviceDate:'2026-10-12',amount:100}],'2026-10-01','2026-10-26');assert.equal(r.excluded.length,2);assert.equal(r.totals.common,100);assert.deepEqual(r.commonDetails['Подписки'],[{date:'2026-10-12',amount:100}]);
r=calculate([{...line,quantity:1},{...line,article:'B',quantity:1},{...line,article:'C',quantity:1},{...exp,amount:100}],'2026-10-01','2026-10-26');assert.equal(r.totals.allocated,100);assert.equal(r.rows.find(x=>x.article==='A').expenses['Подписки'],34);
console.log('PASS: subscription proportion and cents, status signs, missing V warning, date cohort, no-buyout fallback');

r=calculate([line,{...line,article:'B',orderDate:'2026-10-02'},exp],'2026-10-01','2026-10-02');
assert.equal(r.rows.find(x=>x.article==='A').expenses['Подписки'],699000);
assert.equal(r.rows.find(x=>x.article==='B').expenses['Подписки'],undefined);

async function returnReconciliation(){
 const {projectDeliveries,reportDeliveries,reconcileRefunds}=require('../lib/yandex/delivery-ledger.ts');
 const {checkReturns,supplementRefunds}=require('../lib/yandex/return-check.ts');
 const {orderFacts,diagnoseDeliveries}=require('../lib/yandex/report-evidence.ts');
 const {financialReport}=require('../lib/yandex/finance-profit.ts');
 const from='2026-11-01',to='2026-11-30',article='current',orderId='10001';
 const sale=Object.freeze({...line,orderDate:from,orderId,article,quantity:1,price:139200,amount:139200});
 const ret={...sale,status:'Возврат оформлен',reportShop:'88',reportBusiness:'333',deliveredUnits:1};
 const dated={...ret,deliveryDate:'2026-12-02'};
 const proof=reportDeliveries([dated]);
 assert.equal(proof.length,1);
 assert.equal(dated.status,'Возврат оформлен');
 assert.equal(projectDeliveries([sale],proof,from,to).rows.length,0);
 assert.equal(projectDeliveries([sale],proof,'2026-12-01','2026-12-31').rows[0].orderDate,dated.deliveryDate);
 for(const rows of [[ret],[{...dated,quantity:2}],[{...dated,deliveryDate:'2026-10-31'}],[dated,dated]])
  assert.equal(reportDeliveries(rows).length,0);
 const {facts}=orderFacts([ret],'333',from,to);
 const p=projectDeliveries([sale],[],from,to),details=[];
 diagnoseDeliveries(p.unmatched,facts,details);
 assert.match(details[0].reason,/возврата денег/);
 const payment={id:1234,orderId,returnType:'RETURN',refundStatus:'REFUNDED',items:[{shopSku:'old',count:1}]};
 const pending={...payment,refundStatus:'WAITING_FOR_DECISION'};
 await checkReturns(facts,async path=>{
  assert.match(path,/campaigns\/88\/returns\?orderIds=10001/);
  return {result:{returns:[pending,{...payment,orderId:999},{...payment,returnType:'UNREDEEMED'}]}};
 });
 assert.equal(facts[0].refunds,undefined);
 const verified=[];
 const calc=()=>{
  const fees=[12,10800,6960,2227,16704].map((amount,i)=>({...sale,source:'expense',amount,
   sheet:'fee'+i,orderDate:i?'2026-11-09':from,serviceDate:i?'2026-11-09':from}));
  return financialReport([...p.rows,...fees],from,to,
   [{master_code:'M',valid_from:from,cost_cents:40420,mayak_cents:455,version:1}],
   [{offer_id:article,master_code:'M'}],
   [{order_id:orderId,article,order_date:from,quantity:1,status:'DELIVERED',fulfillment:'fby'}],true,verified).rows[0];
 };
 reconcileRefunds(p,verified);
 assert.equal(p.legacy,1);
 const before=calc();
 assert.equal(before.result,61622);
 await checkReturns(facts,async path=>({result:{returns:[payment],paging:path.includes('pageToken')?{}:{nextPageToken:'next'}}}));
 for(let pass=0;pass<2;pass++)supplementRefunds(verified,facts,s=>s==='old'?article:s);
 assert.equal(verified.length,1);
 const replay=orderFacts([ret],'333',from,to).facts;
 await checkReturns(replay,async()=>({result:{returns:[]}}),facts);
 assert.deepEqual(replay[0].refunds,facts[0].refunds);
 const other=orderFacts([{...ret,reportShop:'89'}],'333',from,to).facts;
 await checkReturns(other,async()=>({result:{returns:[]}}),facts);
 assert.equal(other[0].refunds,undefined);
 await assert.rejects(checkReturns(replay,async()=>({result:{returns:[{...payment,items:[{shopSku:'old',count:2}]}]}})),/противоречие/);
 verified.push({...verified[0]}); // same refund in operational feed
 assert.deepEqual(reconcileRefunds(p,verified),[sale]);
 assert.deepEqual(reconcileRefunds(p,verified),[]);
 assert.equal(p.legacy,0);
 const after=calc();
 assert.deepEqual([after.income,after.cogs,after.expense,after.mayak,after.result],[0,0,36703,455,-37158]);
 assert.deepEqual(calc(),after);
 const partial=projectDeliveries([{...sale,quantity:2}],[],from,to);
 reconcileRefunds(partial,verified);
 assert.equal(partial.legacy,1);
 assert.equal(calculate(partial.rows,from,to,verified).totals.buyouts,1);
 const split=reportDeliveries([{...dated,status:sale.status,quantity:2,excludedUnits:1},{...dated,quantity:2}]);
 const projected=projectDeliveries([sale],split,from,dated.deliveryDate);
 assert.equal(calculate(projected.rows,from,dated.deliveryDate,verified).totals.buyouts,1);
 console.log('PASS: pending / refunded / partial / duplicate / split / billing date / COGS / Mayak');
}
returnReconciliation().catch(e=>{console.error(e);process.exitCode=1});
