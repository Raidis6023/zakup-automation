const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
}).outputText,file);
const {verifyPublishedDays,periodProfit}=require('../lib/finance-register.ts');
const sql=file=>fs.readFileSync('supabase/migrations/'+file+'.sql','utf8');
assert.equal(periodProfit([1100,2100],-2689,0),511);
assert.equal(periodProfit([10,null],-20,0),null);
assert.equal(periodProfit([10],-20,1),null);
assert.equal(periodProfit([0],0,0),0);

async function run(){
 const db=new PGlite();
 const one=async(q,values=[])=>Object.values((await db.query(q,values)).rows[0])[0];
 try{
  await db.exec('create role anon;create role authenticated;create role service_role;');
  await db.exec(sql('20261018_ozon_financier_agent').split('create table if not exists public.ozon_finance_sku_map')[0]);
  await db.exec(sql('20261018_ozon_finance_paged_sync'));
  await db.exec(sql('20261021_financier_rolling_31day_schedule').split('create or replace function')[0]);
  await db.exec(sql('20261030063827_wb_finance_auxiliary_cache'));
  await db.exec(sql('20261021_wb_finance_cache'));
  await db.exec("create table wb_finance_daily_lines(snapshot_day date,line_index int,payload jsonb,source_run_day date,primary key(snapshot_day,line_index));create table wb_finance_daily_snapshots(snapshot_day date primary key,source_run_day date,line_count int,captured_at timestamptz)");
  await db.exec(sql('20261021_financier_split_multi_sku_item_fees').split('create or replace function public.ozon_finance_unallocated')[0]);
  await db.exec(`
   create table ozon_finance_sku_map(account_key text,sku text,offer_id text,master_code text);
   create table yandex_finance_reports(id uuid,business_id bigint,status text,created_at timestamptz default now());
   create table yandex_finance_lines(report_id uuid,payload jsonb);
   create table yandex_finance_daily_orders(snapshot_day date,source_report_id uuid,order_id text,quantity int);
   create table yandex_finance_programs(order_id text,program text);
   create table products(id int,offer_id text,master_code text);
   create table ozon_sales_daily(product_id int,sale_date date,sales_quantity int,cancelled_quantity int,cluster_id text,cluster_name text,raw_payload jsonb);
   create table ozon_sales_sync_runs(date_from date,date_to date,status text,completed_days int);
   create table ozon_finance_costs(master_code text,unit_cost_rub numeric,valid_from date);
   create table ozon_finance_mayak(master_code text,unit_cost_rub numeric,valid_from date);
   create function ozon_finance_ad_by_sku(date,date,text) returns table(sku text)
    language sql as 'select null::text where false';
  `);
  await db.exec(sql('20261020_financier_detailed_report'));
  await db.exec(sql('20261020_financier_itemized_sku_breakdown'));
  await db.exec(sql('20261223130000_finance_daily_register'));
  await db.exec(`
   create table ozon_finance_ad_sku_daily(day date,account_key text,sku text,expense_rub numeric);
   create table yandex_finance_order_quantities(order_date date,report_id uuid,order_id text,quantity int);
   create function ym_pending_cancellations(date,date,text) returns table(id text,business text)
    language sql as 'select null::text,null::text where false';
  `);
  await db.exec(sql("20261223153000_finance_attribution"));
  await db.exec(sql("20261223173000_yandex_report_facts"));
  const prefix="select panda_sales_prefix('2026-11-27')";
  assert.deepEqual(await one(prefix),[]);
  await db.exec("insert into ozon_sales_sync_runs values ('2026-11-01','2026-11-28','success',28);insert into ozon_sales_daily select 1,'2026-11-01'::date+i,3,0,'c','c','{}' from generate_series(0,26) i");
  assert.equal((await one(prefix)).length,27);
  await db.exec("delete from ozon_sales_daily where sale_date='2026-11-10'");
  const retained=await one(prefix);
  assert.equal(retained.length,26);
  assert.ok(retained.every(row=>row.sale_date!=='2026-11-10'));
  const plan="select ozon_finance_schedule_window('2026-11-29',28,1)";
  assert.equal((await one(plan)).missing,28);
  assert.equal((await one(plan)).already_planned,true);
  await db.exec(`
   insert into ozon_finance_accruals(run_id,day,row_index,amount,sku,raw)
   select run_id,day,n,0.01,n::text,'{}' from ozon_finance_page_jobs cross join generate_series(1,1501) n
   where day='2026-11-26';
   insert into ozon_finance_accruals(run_id,day,row_index,amount,sku,unit_number,accrued_category,raw)
   select run_id,day,0,1,'4000','abc','POSTING',
     '{"posting":{"delivery_schema":"fbs","products":[{"sku":"4000","commission":{},"quantity":2}]}}'
   from ozon_finance_page_jobs where day between '2026-11-26' and '2026-11-27';
   insert into ozon_finance_accruals(run_id,day,row_index,amount,type_id,raw)
   select run_id,day,1502,-2689,'PPC','{}' from ozon_finance_page_jobs where day='2026-11-26';
   insert into ozon_finance_sync_days(day,active_run_id,record_count)
   select day,run_id,(select count(*) from ozon_finance_accruals a where a.run_id=j.run_id)
   from ozon_finance_page_jobs j;
   update ozon_finance_page_jobs set status='complete';
  `);
  await db.exec(sql('20261018_ozon_finance_actual_buyouts_cache').split('create or replace function')[0]);
  await db.exec(sql('20261224095500_ozon_realized_profit'));
  await db.exec(sql('20261224130500_ozon_posting_subtotals'));
  const adSchema=sql('20261020_financier_ad_attribution');
  await db.exec(adSchema.slice(adSchema.indexOf('create table if not exists public.ozon_finance_ad_sync_jobs'),adSchema.indexOf('alter table')));
  await db.exec(sql('20261021_financier_historical_ad_campaigns').split('create index')[0]);
  await db.exec(sql('20261224154000_ozon_promotion_period'));
  await db.exec("update ozon_finance_accruals set type_id='41' where type_id='PPC'");
  const gaps="select count(*)::int from ozon_requeue_missing_promotions('2026-11-29')";
  assert.equal(await one(gaps),1);
  await db.exec("update ozon_finance_ad_sync_jobs set status='complete'");
  assert.equal(await one(gaps),1);
  assert.equal(await one(gaps),1);
  assert.equal(await one("select sum(replay_count)::int from ozon_finance_ad_sync_jobs"),1);
  await db.exec("update ozon_finance_accruals set type_id='PPC' where type_id='41'");
  await db.exec(`update ozon_finance_accruals set raw=jsonb_set(raw,'{posting,products,0,commission}',case when day='2026-11-26'
   then '{"sale_amount":{"amount":"45.00"}}'::jsonb else '{"sale_amount":{"amount":"-45.00"}}'::jsonb end) where sku='4000'`);
  await db.exec(`insert into ozon_finance_accruals(run_id,day,row_index,amount,accrued_category,raw)
    select run_id,day,2000,10,'POSTING','{"posting":{"products":[{"sku":"501","quantity":1,"commission":{"sale_amount":{"amount":"6"}}},{"sku":"502","quantity":1,"commission":{"sale_amount":{"amount":"4"}}}]}}'
    from ozon_finance_page_jobs where day='2026-11-25'`);
  assert.equal(await one("select sum(amount)::int from ozon_finance_report_v3('2026-11-25','2026-11-25') where sku='501'"),6);
  await db.exec("update ozon_finance_accruals set amount=11 where day='2026-11-25' and row_index=2000");
  assert.equal(await one("select sum(amount)::int from ozon_finance_report_v3('2026-11-25','2026-11-25') where sku is null"),11);
  await db.exec(`update ozon_finance_accruals set raw='{"posting":{"products":[
    {"sku":"501","commission":{"sale_price":{"amount":"10"},"sale_commission":{"amount":"-3"}}},
    {"sku":"502","commission":{"sale_price":{"amount":"5"},"sale_commission":{"amount":"-1"}}}]}}'
    where day='2026-11-25' and row_index=2000`);
  assert.equal(await one("select sum(amount)::int from ozon_finance_report_v3('2026-11-25','2026-11-25') where sku='501'"),7);
  await db.exec(`update ozon_finance_accruals set raw=jsonb_set(jsonb_set(raw,
   '{posting,products,0,commission,sale_amount}','{"amount":"6"}'),
   '{posting,products,1,commission,sale_amount}','{"amount":"5"}')
   where day='2026-11-25' and row_index=2000`);
  assert.equal(await one("select sum(amount)::int from ozon_finance_report_v3('2026-11-25','2026-11-25') where sku is null"),11);
  await db.exec("delete from ozon_finance_accruals where day='2026-11-25' and row_index=2000");
  const actual=()=>one("select panda_ozon_realized_register('2026-11-27','2026-11-27','main')");
  assert.deepEqual((await actual()).movements,[{sku:'4000',rate_day:'2026-11-26',sold:0,returned:2}]);
  await db.exec("insert into ozon_finance_buyout_coverage values('main','2026-11-27','verified_actual_buyouts',now()); insert into ozon_finance_buyouts_daily(account_key,sale_date,sku,buyout_units,source) values('main','2026-11-27','4000',3,'verified_actual_buyouts')");
  assert.deepEqual((await actual()).movements,[{sku:'4000',rate_day:'2026-11-27',sold:3,returned:0}]);
  const read=(a,b)=>one("select panda_ozon_register($1,$2,'main')",['2026-11-'+a,'2026-11-'+b]);
  const report=await read(26,27);
  const period=(a,b)=>one("select panda_ozon_register($1,$2,'main')",[a,b]);
  const checkSum=r=>verifyPublishedDays(r.days,r.ledger);
  const long=await period('2026-11-05','2026-12-22');
  assert.equal(checkSum(long),checkSum(await period('2026-11-05','2026-11-26'))+checkSum(await period('2026-11-27','2026-12-22')));
  assert.equal(long.packing[0].amount,40);
  await period('2026-01-01','2027-01-01');
  await assert.rejects(period('2026-01-01','2027-01-02'),/Invalid finance scope/);
  assert.equal(report.ledger.length,1503);
  assert.equal(verifyPublishedDays(report.days,report.ledger),1501+200-268900);
  assert.throws(()=>verifyPublishedDays(report.days,report.ledger.slice(0,1000)));
  assert.throws(()=>verifyPublishedDays(report.days.concat(report.days),report.ledger));
  assert.equal(report.packing[0].amount,40);
  assert.equal((await read(26,26)).packing[0].amount,40);
  assert.deepEqual((await read(27,27)).packing,[]);
  await assert.rejects(db.exec("update ozon_finance_sync_days set record_count=0,active_run_id=gen_random_uuid() where day='2026-11-26'"),/Empty Seller/);
  await assert.rejects(db.exec("update ozon_finance_sync_days set record_count=2 where day='2026-11-26'"),/Incomplete Seller/);
  assert.deepEqual((await read(26,27)).days,report.days);
  assert.equal((await one("select ozon_finance_schedule_window('2026-11-30',28,1)")).refresh,0);
  assert.deepEqual((await read(26,27)).days,report.days);
  await db.exec("update ozon_finance_page_jobs set status='complete';delete from ozon_finance_schedule_runs where local_date='2026-11-29'");
  const sunday=await one(plan);
  assert.equal(sunday.refresh,1);
  assert.equal(sunday.weekly_full_refresh,false);
  const issue=()=>one("select finance_publish_wb_daily('2026-11-27')");
  await db.exec("insert into wb_finance_cache_jobs(run_day,date_from,date_to,rows_saved,status,completed_at) values('2026-11-27','2026-11-26','2026-11-26',1,'complete',now());insert into wb_finance_cache_lines values('2026-11-27',0,jsonb_build_object('rrDate','2026-11-26','rrdId','900719925474099311'))");
  assert.equal(await issue(),1);
  assert.equal(await issue(),1);
  await db.exec("update wb_finance_cache_jobs set date_from='2026-11-25'");
  await assert.rejects(issue(),/Incomplete WB/);
  await db.exec("update wb_finance_cache_jobs set rows_saved=2;insert into wb_finance_cache_lines select run_day,1,payload from wb_finance_cache_lines");
  await assert.rejects(issue(),/duplicate WB/);
  assert.equal(await one('select count(*)::int from wb_finance_daily_lines'),1);
  assert.equal(await one('select count(*)::int from panda_wb_finance_versions'),1);
  const id=await one("insert into wb_finance_storage_tasks(date_from,date_to,remote_task_id,status) values('2026-11-26','2026-11-26','abc','generating') returning id");
  await db.exec("insert into wb_finance_storage_daily(snapshot_day,row_key,amount,payload) values('2026-11-26','old',55,'{}')");
  const next={snapshot_day:'2026-11-26',row_key:'new',amount:33,payload:{}};
  const publish=(rows,remote='abc')=>one('select panda_publish_storage($1,$2,$3)',[id,remote,JSON.stringify(rows)]);
  await assert.rejects(publish([]),/Incomplete storage/);
  await assert.rejects(publish([next],'stale'),/Stale storage/);
  await assert.rejects(publish([next,next]),/duplicate key/);
  const amount=async()=>Number(await one('select sum(amount) from wb_finance_storage_daily'));
  assert.equal(await amount(),55);
  assert.equal(await publish([next]),1);
  assert.equal(await publish([next]),0);
  assert.equal(await amount(),33);
  assert.equal((await one('select rows from panda_storage_versions'))[0].amount,55);
  await db.exec("insert into yandex_finance_reports values(gen_random_uuid(),333,'ready');insert into yandex_finance_daily_orders select '2026-11-26',id,'111',1 from yandex_finance_reports");
  const {projectDeliveries}=require('../lib/yandex/delivery-ledger.ts');
  const line={source:'income',orderId:'101',article:'abc',orderDate:'2026-11-29',status:'Доставлен покупателю',quantity:3,price:500,deliveryDate:'2026-12-01',deliveredUnits:2};
  const fee={source:'expense',serviceDate:'2026-11-29',amount:123};
  await db.query("insert into panda_ym_delivery_batches values('manual','2026-11-01','2026-12-20',now(),$1)",[JSON.stringify([line])]);
  await db.query("insert into yandex_finance_lines select id,$1 from yandex_finance_reports",[JSON.stringify(line)]);
  const calc=async (a,b)=>projectDeliveries([line,fee],await one("select panda_ym_delivery_slice($1,$2)",[a,b]),a,b);
  assert.deepEqual((await calc('2026-11-01','2026-11-30')).rows,[fee]);
  const dec=await calc('2026-12-01','2026-12-22');
  assert.equal(dec.delivered.length,1);
  assert.equal(dec.rows[1].amount,1000);
  assert.equal(dec.rows[1].orderDate,'2026-12-01');
  assert.equal((await calc('2026-11-01','2026-12-22')).rows.length,2);
  assert.equal(line.orderDate,'2026-11-29');
  const {financeOffers}=require('../lib/yandex/finance-offers.ts');
  const {netDeliveredEntries}=require('../lib/yandex/finance.ts');
  const old={offer_id:'old',master_code:'E1',market_sku:'123',first_seen_at:'2026-10-01',last_seen_at:'2026-11-01',is_active:true};
  const fresh={...old,offer_id:'fresh',first_seen_at:'2026-11-02',last_seen_at:'2026-12-01'};
  const items=[old,fresh,{...old,offer_id:'other',master_code:'E2'}];
  const earlier={...line,article:'old',quantity:6};
  const newer={...line,article:'fresh',quantity:6,deliveredUnits:4,excludedUnits:2};
  const renamed=financeOffers(items,[earlier],[],[newer]);
  assert.equal(renamed.current('old'),'fresh');
  assert.equal(renamed.current('other'),'other');
  const previous={...fresh,offer_id:'TEST-123'};
  const standard={...old,offer_id:'Товар, арт. TEST-123',is_active:false};
  const model=financeOffers([previous,standard],[],[],[]);
  assert.equal(model.current('TEST-123'),standard.offer_id);
  assert.equal(model.current(standard.offer_id),standard.offer_id);
  const otherVariant={...previous,offer_id:'TEST-123B',market_sku:'777'};
  assert.equal(financeOffers([otherVariant,standard],[],[],[]).current('TEST-123B'),'TEST-123B');
  assert.equal(renamed.current('unknown'),'unknown');
  assert.equal(renamed.current(renamed.current('old')),'fresh');
  const newReport=(a,b)=>projectDeliveries([earlier,{...fee,article:'old'}].map(renamed.canonical),
    [newer,newer].map(renamed.canonical),a,b);
  const before=newReport('2026-11-01','2026-11-30');
  assert.equal(before.legacy,0);
  assert.deepEqual(before.rows,[{...fee,article:'fresh'}]);
  const after=newReport('2026-11-01','2026-12-01');
  assert.equal(after.rows.length,2);
  const refunds=[{article:'old',order_id:'101',quantity:2,return_id:'1'},
   {article:'fresh',order_id:'101',quantity:2,return_id:'1'}].map(renamed.canonical);
  const net=netDeliveredEntries(after.rows,refunds);
  assert.equal(net.length,1);assert.equal(net[0].netQuantity,4);assert.equal(net[0].netAmount,2000);
  assert.equal(netDeliveredEntries([{...newer,quantity:6,excludedUnits:0}],refunds)[0].netQuantity,4);
  assert.equal(earlier.article,'old');assert.equal(earlier.quantity,6);
  const concurrent=[old,{...old,offer_id:'fresh',market_sku:'321'}];
  assert.equal(financeOffers(concurrent,[],[],[]).current('old'),'old');
  assert.equal(financeOffers(concurrent,[earlier],[],[newer]).current('old'),'fresh');
  for(const diff of [{price:3},{quantity:7},{orderId:'102'},{orderDate:'2026-11-28'},{article:'other'}])
   assert.equal(financeOffers(concurrent,[earlier],[],[{...newer,...diff}]).current('old'),'old');
  assert.equal(financeOffers(items,[],[{article:'old',order_id:'101'},{article:'fresh',order_id:'101'}],[]).current('old'),'old');
  assert.equal(financeOffers(items,[],[],[]).current('old'),'fresh');
  const {orderFacts,cancellationShops,diagnoseDeliveries,saveMissingPrograms}=require('../lib/yandex/report-evidence.ts');
  const raw={...line,reportBusiness:'333',reportShop:'88',reportProgram:'FBS'};
  const cancelled={...raw,orderId:'102',status:'Отменён',orderDate:'2026-12-08',deliveryDate:undefined};
  const {facts,programs}=orderFacts([raw,raw,cancelled],'333','2026-12-01','2026-12-20');
  assert.deepEqual(programs,[{order_id:'101',program:'FBS'},{order_id:'102',program:'FBS'}]);
  assert.deepEqual([...cancellationShops(facts,'333',new Set(['101','102'])).get('88')],['102']);
  assert.equal(cancellationShops(facts,'444',new Set(['102'])).size,0);
  const november=rows=>orderFacts(rows,'333','2026-11-01','2026-11-30');
  assert.equal(november([raw,{...raw,reportProgram:'FBY'}]).programs.length,0);
  assert.equal(november([{...raw,reportShop:undefined}]).programs.length,0);
  assert.equal(november([line]).programs.length,0);
  assert.throws(()=>november([{...raw,reportBusiness:'123'}]),/бизнес/);
  const registry=new Map([['101','FBY']]);
  const store={from:table=>({upsert:(values,opts)=>{
   assert.equal(table,'yandex_finance_programs');assert.equal(opts.ignoreDuplicates,true);
   let count=0;
   for(const row of values)if(!registry.has(row.order_id)){registry.set(row.order_id,row.program);count++;}
   return {count};
  }})};
  assert.equal(await saveMissingPrograms(store,programs),1);
  assert.equal(await saveMissingPrograms(store,programs),0);
  assert.equal(registry.get('101'),'FBY');
  await db.query("update panda_ym_delivery_batches set order_facts=$1 where report_ref='manual'",[JSON.stringify(facts)]);
  const audit=()=>one("select panda_ym_order_facts('2026-11-01','2026-11-30')");
  assert.equal((await audit()).length,2);
  await db.query("insert into panda_ym_delivery_batches values('next','2026-12-01','2026-12-21',now()+interval '1 day',$1,$2)",[JSON.stringify([raw]),JSON.stringify([facts[0]])]);
  assert.equal((await audit()).length,1);
  assert.equal((await calc('2026-11-01','2026-12-22')).rows.length,2);
  assert.deepEqual(diagnoseDeliveries([raw,{...raw,article:'x'},cancelled,{...raw,orderId:'999'}],facts),
    {absent:1,sku:1,status:1,date:0,other:1});
  const pending=()=>one("select count(*)::int from panda_unresolved_orders('2026-11-26','2026-11-27')");
  assert.equal(await pending(),1);
  await db.exec("insert into yandex_finance_programs values('111','FBY')");
  assert.equal(await pending(),0);
  await db.exec(`insert into yandex_finance_order_quantities
    select '2026-11-26',id,n::text,1 from yandex_finance_reports cross join generate_series(111,171) n;`);
  const repair=async after=>(await db.query("select * from panda_order_repair_page('2026-11-26','2026-11-27',$1)",[after])).rows;
  const first=await repair('');
  assert.equal(first.length,51);
  assert.equal(first[0].id,'112');
  assert.equal((await repair(first[49].id)).length,10);
  await db.exec(`insert into products values(925,'alias','AB'),(926,'other','CD');
    insert into ozon_sales_daily(product_id,sale_date,sales_quantity,cancelled_quantity,raw_payload)
    values(925,'2026-11-26',1,0,'{"ozon_skus":["123","456"]}'),(926,'2026-11-27',1,0,'{"ozon_skus":["456"]}');`);
  const canonical=(await read(26,26)).sku_links;
  assert.deepEqual(canonical.filter(x=>['123','456'].includes(x.sku)),[{sku:'123',master_code:'AB',offer_id:'alias'}]);
  console.log('PASS daily register, publication, retry, rollback, attribution and order repair');
 }finally{await db.close();}
}
run().catch(e=>{console.error(e.message,e.detail,e.stack?.slice(0,420));process.exitCode=1});
