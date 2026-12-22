const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
}).outputText,file);
const {confirmedPrograms,orderModel}=require('../lib/yandex/finance-orders.ts');
const {financialReport}=require('../lib/yandex/finance-profit.ts');
const ids=new Set(['11','12','13','14']);
assert.deepEqual(confirmedPrograms({orders:[
 {orderId:11,programType:'FBY'},{orderId:11,programType:'FBY'},
 {orderId:12,programType:'FBS'},{orderId:13,programType:'FBS',fake:true},
 {orderId:14},{orderId:15,programType:'FBS'}]},ids),
 [{order_id:'11',program:'FBY'},{order_id:'12',program:'FBS'}]);
assert.throws(()=>confirmedPrograms({orders:[{orderId:11,programType:'FBY'},{orderId:11,programType:'FBS'}]},ids));
assert.equal(orderModel('FBS','Яндекс Маркет'),'fbs');
assert.equal(orderModel('FBY',null),'fby');
assert.equal(orderModel('DBS','Склад продавца'),'other');
assert.equal(orderModel(undefined,null),'unknown');
const day='2026-11-20', rates=[{master_code:'00TEST',valid_from:day,cost_cents:1200,mayak_cents:130,version:1}];
const orders=['FBY','FBS'].map((p,i)=>({order_id:String(11+i),article:'item',name:'item',order_date:day,
 quantity:i+1,fulfillment:orderModel(p,null),status:'DELIVERED'}));
const result=os=>financialReport([],day,day,rates,[{offer_id:'item',master_code:'00TEST'}],os,true).rows[0];
assert.equal(result(orders).mayak,130);
assert.equal(result(orders).packing,4000);
assert.equal(result([...orders,{...orders[0],fulfillment:'other'}]).result,null);
assert.equal(result([...orders,{...orders[0],fulfillment:'unknown'}]).result,null);
async function test(){
 const db=new PGlite();
 const report='11111111-1111-1111-1111-111111111111';
 try{
 await db.exec(`
 create role anon;create role authenticated;create role service_role bypassrls;
 create table yandex_finance_reports(id uuid primary key,status text,date_from date,date_to date,line_count int,order_units_complete boolean,error text);
 create table yandex_finance_lines(report_id uuid,line_index int,payload jsonb);
 create table yandex_finance_order_quantities(report_id uuid,order_date date,order_id text,item_id text,article text,name text,quantity int,status text,in_transit_quantity int,realization_total_cents bigint);
 create table yandex_finance_daily_orders(snapshot_day date,order_id text,item_id text,article text,name text,quantity int,status text,in_transit_quantity int,realization_total_cents bigint,source_report_id uuid);
 create table yandex_finance_daily_lines(snapshot_day date,line_index int,payload jsonb,source_report_id uuid,primary key(snapshot_day,line_index));
 create table yandex_finance_daily_snapshots(snapshot_day date primary key,source_report_id uuid,line_count int,order_count int,captured_at timestamptz);
 insert into yandex_finance_reports values('${report}','ready','2026-11-20','2026-11-20',3,true,null);
 insert into yandex_finance_lines values
 ('${report}',1,'{"orderDate":"2026-11-20","sheet":"A"}'),
 ('${report}',2,'{"orderDate":"2026-11-20","sheet":"A"}'),
 ('${report}',3,'{"orderDate":"2026-11-19","sheet":"B"}');
 insert into yandex_finance_daily_lines values('2026-11-19',1,'{"sheet":"keep"}','${report}');
 insert into yandex_finance_order_quantities values('${report}','2026-11-20','11','1','a','a',2,'DELIVERED',0,0);
 `);
 await db.exec(fs.readFileSync('supabase/migrations/20261221152000_yandex_order_program_history.sql','utf8'));
 const q=async s=>(await db.query(s)).rows;
 const restore=async()=> (await q("select ym_restore_verified_days('2026-11-20','2026-11-20') as value"))[0].value;
 await q("select finance_publish_yandex_daily('"+report+"')");
 assert.equal((await q("select * from yandex_finance_daily_lines where snapshot_day='2026-11-19'")).length,1);
 const todo=()=>q("select * from ym_pending_programs('2026-11-20','2026-11-20','')");
 assert.deepEqual(await todo(),[{id:'11'}]);
 await db.exec("insert into yandex_finance_programs(order_id,program) values ('11','FBY')");
 assert.deepEqual(await todo(),[]);
 await db.exec("delete from yandex_finance_daily_lines where snapshot_day='2026-11-20' and line_index=0");
 assert.deepEqual(await restore(),{restored:1,unresolved:[]});
 assert.deepEqual(await restore(),{restored:0,unresolved:[]});
 await db.exec("delete from yandex_finance_daily_lines where snapshot_day='2026-11-20' and line_index=1;update yandex_finance_daily_lines set payload='{}' where snapshot_day='2026-11-20'");
 assert.deepEqual(await restore(),{restored:0,unresolved:['2026-11-20']});
 await db.exec(`
  alter table yandex_finance_reports add column business_id bigint default 42;
  insert into yandex_finance_order_quantities
   select '${report}',date '2026-11-20',id::text,'7','a','a',2,'CANCELLED',0,0
   from generate_series(11,15) id;
  insert into yandex_finance_daily_orders
   select order_date,order_id,item_id,article,name,quantity,status,in_transit_quantity,realization_total_cents,report_id
   from yandex_finance_order_quantities where status='CANCELLED';
 `);
 await db.exec(fs.readFileSync('supabase/migrations/20261222113000_yandex_cancellation_evidence.sql','utf8'));
 assert.deepEqual((await q("select day::text from ym_finance_history_days()")).map(x=>x.day),['2026-11-20','2026-11-19']);
 const before=await q("select * from yandex_finance_daily_orders order by order_id");
 const pending=()=>q("select * from ym_pending_cancellations('2026-11-20','2026-11-20','')");
 assert.deepEqual((await pending()).map(x=>x.id),['12','13','14','15']);
 const {cancellationStatus}=require('../lib/yandex/cancellation-stage.ts');
 const mod={exports:{}};
 const js=ts.transpileModule(fs.readFileSync('lib/yandex/cancellation-repair.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
 }).outputText;
 const calls=[];
 async function provider(url,request){
  calls.push(new URL(url).pathname);
  const body=JSON.parse(request.body);
  if(url.includes('/businesses/42/'))return Response.json({orders:body.orderIds.map(orderId=>({
   orderId,programType:'FBS',campaignId:orderId<14?21:22,status:'CANCELLED'
  }))});
  const shop=url.includes('/21/')?21:22;
  assert(body.orders.every(id=>shop===21?id<14:id>=14));
  return Response.json({status:'OK',result:{orders:[
   {id:12,status:shop===21?'CANCELLED_IN_DELIVERY':'CANCELLED_IN_PROCESSING'},
   {id:13,status:'CANCELLED_BEFORE_PROCESSING'},{id:14,status:'CANCELLED_IN_PROCESSING'},
   {id:15,status:'CANCELLED_IN_DELIVERY',fake:true},{id:15,status:'UNKNOWN'}
  ]}});
 }
 new Function('require','module','exports','fetch',js)(name=>name.endsWith('secrets')?
  {getIntegrationSecret:async()=>'test'}:require('../lib/yandex/'+name+'.ts'),mod,mod.exports,provider);
 const mock={
  rpc:async()=>({data:await pending()}),
  from:table=>({upsert:async(rows,options)=>{
   assert(options.ignoreDuplicates);
   if(table==='ym_cancellation_evidence')for(const row of rows){
    await db.query('insert into ym_cancellation_evidence(order_id,business_id,campaign_id,stage) values ($1,$2,$3,$4) on conflict do nothing',
     [row.order_id,row.business_id,row.campaign_id,row.stage]);
   }else assert.equal(table,'yandex_finance_programs');
   return {error:null};
  }})
 };
 const run=()=>mod.exports.repairBatch(mock,day,day,'',AbortSignal.timeout(5000));
 assert.equal((await run()).confirmed,3);
 assert.equal(calls.length,3);
 assert.equal((await run()).confirmed,0);
 assert.deepEqual(await pending(),[{id:'15',business:'42'}]);
 const saved=await q('select * from ym_cancellation_evidence order by order_id');
 assert.equal(saved.length,3);
 assert.deepEqual(before,await q("select * from yandex_finance_daily_orders order by order_id"));
 const position=(id,item='7')=>({...orders[1],item_id:item,order_id:id,status:'CANCELLED',
  fbsStatus:cancellationStatus('CANCELLED','PROCESSING',saved.filter(s=>s.order_id===id))});
 const positions=['12','13','14'].map(id=>position(id));
 assert.equal(result(positions).packing,4000);
 assert.equal(result([...positions,...positions]).packing,4000);
 assert.equal(result([...positions,position('12','8')]).packing,8000);
 assert.throws(()=>result([...positions,{...position('12'),quantity:5}]));
 assert.equal(result([...positions,position('15')]).result,null);
 assert.equal(result([position('13'),{...position('12'),fulfillment:'unknown'}]).packing,4000);
 assert.equal(cancellationStatus('CANCELLED','CANCELLED_IN_PROCESSING',[saved[0]]),'CANCELLED_UNKNOWN');
 console.log('PASS YM: provider schemes, mixed orders, history boundaries, recovery, duplicates, conflict and replay');
 }finally{await db.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1});
