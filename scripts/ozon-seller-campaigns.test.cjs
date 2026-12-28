const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript");
const {PGlite}=require("@electric-sql/pglite");
require.extensions[".ts"]=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText,file);
const {sellerPlan,settleSeller}=require("../lib/ozon/seller-campaigns");
const sql=name=>fs.readFileSync("supabase/migrations/"+name+".sql","utf8");
async function main(){
 const db=new PGlite();
 const one=async q=>Object.values((await db.query(q)).rows[0])[0];
 try{
 await db.exec('create role anon;create role authenticated;create role service_role;');
 await db.exec(sql("20261018_ozon_financier_agent").split("create table if not exists public.ozon_finance_sku_map")[0]);
 await db.exec(sql("20261020_financier_ad_attribution").split("alter table")[0]);
 await db.exec(sql("20261021_financier_historical_ad_campaigns"));
 await db.exec(`alter table ozon_finance_ad_campaign_tasks drop constraint ozon_finance_ad_campaign_tasks_job_id_campaign_id_key,
 add column day date,add column date_to date,add column metrics_ready boolean default false,add unique(job_id,campaign_id,day);
 alter table ozon_finance_ad_sync_jobs add column rediscover boolean default false;
 create table ozon_finance_sku_map(account_key text,sku text,offer_id text,master_code text);
 create table products(id int,offer_id text,master_code text);
 create table ozon_sales_daily(product_id int,raw_payload jsonb);
 create table ozon_cpo_snapshots(account_key text,day date,items jsonb,report_id uuid,received_at timestamptz);
 insert into ozon_finance_sync_days(day,active_run_id,record_count) values ('2026-12-08',gen_random_uuid(),4);
 insert into ozon_finance_accruals(run_id,day,row_index,amount,type_id,unit_number,raw)
 select active_run_id,day,n,cost,kind,campaign,jsonb_build_object('accrual_id',n)
 from ozon_finance_sync_days cross join (values (1,-100.01,'41','41047414'),(2,10,'41','41047414'),
 (3,-80,'41','23018681'),(4,-5,'54','8814954')) a(n,cost,kind,campaign);
 insert into ozon_finance_accruals(run_id,day,row_index,amount,type_id,unit_number,raw)
 values(gen_random_uuid(),'2026-12-08',1,-500,'41','12345','{}');
 insert into ozon_finance_ad_sku_daily(day,campaign_id,sku,expense_rub) values ('2026-12-08','23018681','1',80);
 insert into ozon_finance_ad_coverage(day) values('2026-12-08');`);
 await db.exec(sql("20261225140000_ozon_seller_campaigns"));
 const day='2026-12-08',get=()=>one("select ozon_seller_campaigns('2026-12-08','2026-12-08')");
 const charges=[{day,type_id:'41',amount:-170.01},{day,type_id:'54',amount:-5}];
 const links=new Map([['1',{offer_id:'A'}],['2',{offer_id:'B'}]]);
 const report=(data,orders=[])=>settleSeller(data,charges,links,orders);
 const first=await get();
 assert.deepEqual(sellerPlan(first,day).missing,['41047414']);
 assert.equal(await one("select count(*)::int from ozon_seller_ad_coverage"),0);
 assert.deepEqual([...report(first).split],[['A',-80]]);
 const rerun="select * from ozon_requeue_missing_promotions('2026-12-09')";
 await db.exec("update ozon_finance_ad_campaign_tasks set status='requested',report_uuid='active'");
 await db.exec(rerun);
 assert.equal(await one("select count(*)::int from ozon_finance_ad_campaign_tasks where report_uuid='active'"),2);
 await db.exec(`insert into ozon_finance_ad_sku_daily(day,campaign_id,sku,expense_rub)
 values ('2026-12-08','41047414','1',60),('2026-12-08','41047414','2',40);
 insert into ozon_cpo_snapshots values('main','2026-12-08','[{"sku":"2","expense":5}]',gen_random_uuid(),now());`);
 assert.equal(await one("select count(*)::int from ozon_seller_ad_coverage"),1);
 const orders=[{day,rows:[{sku:"2",expense:5}]}];
 const result=report(await get(),orders);
 assert.equal(result.appliedDaily.get(day),-17501);
 assert.deepEqual(Object.fromEntries(result.split),{A:-134.01,B:-41});
 await db.exec(rerun);
 assert.deepEqual(report(await get(),orders),result);
 await db.exec("update ozon_finance_ad_sku_daily set expense_rub=0 where campaign_id='41047414'");
 assert.deepEqual(report(await get(),orders),result);
 await db.exec("update ozon_finance_ad_sku_daily set expense_rub=79 where campaign_id='23018681'");
 assert.equal(await one("select count(*)::int from ozon_ad_sku_revisions"),1);
 assert.deepEqual(report(await get(),orders),result);
 await db.exec("insert into ozon_finance_ad_sku_daily(day,campaign_id,sku,expense_rub) values ('2026-12-08','99999999','2',123)");
 const awaiting=report(await get(),orders);
 assert.equal(awaiting.coverage.size,0);
 assert.deepEqual(awaiting.split,result.split,"Performance without Seller must not add a debit");
 assert.equal(await one("select count(*)::int from ozon_seller_ad_coverage"),0);
 links.delete("2");
 assert.equal(report(await get(),orders).coverage.size,0);
 assert.deepEqual([...report(await get(),orders).split],[['A',-80]]);
 const {orderSpend}=require("../lib/ozon/campaign-metrics");
 assert.deepEqual(orderSpend("SKU;Расход за клик;Расход за заказ, ₽\n123456;100;156,00"),[{sku:"123456",expense:156}]);
 assert.throws(()=>orderSpend("SKU;Расход за клик\n123456;200"));
 const hdr="SKU;SKU продвигаемого товара;Ставка, ₽;Расход (Оплата за заказ), ₽;Расход (Оплата за клик), ₽";
 for(const sep of [";","\t"]){
  const example=(hdr+"\n111111;222222;50;2,25;80\n111111;222222;50;2,75;20\nИтого;;;5;100").replaceAll(";",sep);
  assert.deepEqual(orderSpend(example),[{sku:"222222",expense:5}]);
 }
 assert.deepEqual(orderSpend('SKU,SKU продвигаемого товара,"Расход, ₽"\n111111,222222,5'),[{sku:"222222",expense:5}]);
 assert.throws(()=>orderSpend(hdr+"\n111111;;5;5;0"));
 assert.throws(()=>orderSpend("SKU;Расход;Расход\n123456;100;100"));
 const {restoreAdvertisingStage}=await import("../infra/scheduler/status.mjs");
 const journal={state:"complete",attempts:0,updatedAt:null};
 const resume=()=>restoreAdvertisingStage("/api/agents/ozon-finance-ads",journal);
 resume();assert.equal(journal.state,"complete");
 Object.assign(journal,{attempts:1,updatedAt:"2026-12-28T07:00:00Z"});
 resume();assert.equal(journal.state,"pending");
 journal.state="complete";resume();assert.equal(journal.state,"complete");
 const {sellerSlotOpen,ozonAdSlot}=await import("../infra/scheduler/schedule.mjs");
 assert.equal(ozonAdSlot("2026-12-29T04:46:15+07:00"),"2026-12-29T04:10:00.000Z");
 assert.equal(ozonAdSlot("2026-12-29T23:55:55+07:00"),"2026-12-30T04:10:00.000Z");
 assert.equal(ozonAdSlot("2026-12-29T12:15:25+07:00"),"2026-12-29T05:16:00.000Z");
 for(const [path,start] of [["cron",640],["retry",640],["ads",670],["ads-retry-morning",670]]){
   const when=m=>new Date(Date.UTC(2026,11,28,0,m-420));
   assert.equal(sellerSlotOpen("/api/agents/ozon-finance-"+path,when(start-1)),false);
   assert.equal(sellerSlotOpen("/api/agents/ozon-finance-"+path,when(start)),true);
 }
 await db.exec(`create table ozon_finance_page_jobs(day date,account_key text,run_id uuid,status text,lease_until timestamptz);
 create table ozon_finance_ad_sku_sync_status(day date,account_key text,source text,expense_rub numeric);
 insert into ozon_finance_page_jobs values ('2026-12-08','main',gen_random_uuid(),'running',now()+interval '1 minute');`);
 await db.exec(sql("20261228110000_ozon_late_seller"));
 await db.exec(`insert into ozon_finance_accruals(run_id,day,row_index,amount,type_id,unit_number,raw)
 select j.run_id,j.day,a.row_index,a.amount,a.type_id,a.unit_number,a.raw from ozon_finance_page_jobs j
 join ozon_finance_sync_days d using(day) join ozon_finance_accruals a on a.run_id=d.active_run_id where a.row_index<>1;`);
 const publish="update ozon_finance_sync_days set active_run_id=(select run_id from ozon_finance_page_jobs),record_count=4 where day='2026-12-08'";
 await assert.rejects(db.exec(publish),/previously confirmed/);
 const add=id=>db.exec("insert into ozon_finance_accruals(run_id,day,row_index,amount,type_id,unit_number,raw) select run_id,day,1,-100.01,'41','41047414',jsonb_build_object('accrual_id',"+id+") from ozon_finance_page_jobs");
 await add(2);
 await assert.rejects(db.exec(publish),/duplicate/);
 await db.exec("update ozon_finance_accruals set raw=jsonb_build_object('accrual_id',1) where row_index=1 and run_id=(select run_id from ozon_finance_page_jobs)");
 const before=await get();
 await db.exec(publish);
 assert.deepEqual(await get(),before);
 assert.equal(Number(await one("select billed from ozon_cpo_days('2026-12-08','2026-12-08')")),5);
 await db.exec(`insert into ozon_finance_page_jobs select (now() at time zone 'Asia/Krasnoyarsk')::date-i,'main',gen_random_uuid(),'running',now()+interval '1 minute' from generate_series(1,6) i where (now() at time zone 'Asia/Krasnoyarsk')::date-i<>date '2026-12-08';
 insert into ozon_finance_sync_days(day,active_run_id,record_count,synced_at)
 select day,run_id,0,now()-interval '2 days' from ozon_finance_page_jobs where day<>'2026-12-08';
 insert into ozon_finance_ad_sku_sync_status values ((now() at time zone 'Asia/Krasnoyarsk')::date-1,'main','cpc_sku_current',25);`);
 assert.equal(await one("select count(*)::int from ozon_late_seller_days() where day<>date '2026-12-08'"),await one("select count(*)::int from ozon_finance_sync_days where day<>date '2026-12-08' and day>=(now() at time zone 'Asia/Krasnoyarsk')::date-4"));
 await db.exec("update ozon_finance_sync_days set synced_at=now()");
 assert.equal(await one("select count(*)::int from ozon_late_seller_days()"),0);
 const replay=sql("20261228140000_ozon_order_recovery");
 await db.exec(`update ozon_finance_ad_campaign_tasks set status='failed',report_uuid=null,
 last_error='PANDA_OZON_REPORT_RETRY_V1:{"reason":"CPO_HEADER"}' where campaign_id='CPO_SELECTED';`);
 await db.exec(replay);
 const query="select status from ozon_finance_ad_campaign_tasks where campaign_id='CPO_SELECTED'";
 assert.equal(await one(query),"failed","preserve covered day");
 await db.exec("update ozon_cpo_snapshots set items='[]'");
 await db.exec(replay);
 assert.equal(await one(query),"pending");
 await db.exec(replay);
 assert.equal(await one("select count(*)::int from ozon_finance_ad_campaign_tasks where report_uuid='active'"),1);
 assert.deepEqual(await get(),before);
 // Reproduce a pending CPO sibling behind a failed numeric report.
 await db.exec(`create table app_audit_events(module text,action text,result text,object_type text,object_id text,title text,details jsonb);
 update ozon_finance_ad_campaign_tasks set status='pending',report_uuid=null where campaign_id='CPO_SELECTED';
 insert into ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to,status,last_error)
 select id,'8814954',date_from,date_to,'failed','PANDA_OZON_REPORT_RETRY_V1:{"reason":"CREATE_HTTP_400","count":5}'
 from ozon_finance_ad_sync_jobs where date_from='2026-12-08';
 update ozon_finance_ad_sync_jobs set status='failed',last_error='PANDA_OZON_REPORT_WAIT:2099-12-31T12:00:00Z' where date_from='2026-12-08';`);
 const migrate=sql("20261228170000_ozon_independent_reports");
 await db.exec(migrate);
 await db.exec(rerun);
 assert.equal(await one("select status from ozon_finance_ad_campaign_tasks where campaign_id='8814954'"),"archived");
 assert.equal(await one("select count(*)::int from ozon_ad_replay_history where snapshot->>'campaign_id'='8814954'"),1);
 assert.equal(await one("select status from ozon_finance_ad_sync_jobs where date_from='2026-12-08'"),"pending");
 assert.equal(await one("select count(*)::int from ozon_finance_ad_campaign_tasks where report_uuid='active'"),1);
 assert.equal(await one(query),"pending");
 assert.equal(await one("select details->>'reason' from app_audit_events limit 1"),"CREATE_HTTP_400");
 assert.deepEqual(await get(),before);
 await db.exec(`update ozon_finance_ad_campaign_tasks set status='failed',last_error='PANDA_OZON_REPORT_RETRY_V1:{"reason":"CPO_HEADER","retryAt":"2026-12-29T04:00:00Z"}' where campaign_id='CPO_SELECTED';
 update ozon_finance_ad_sync_jobs set status='failed',last_error='PANDA_OZON_REPORT_WAIT:2099-12-31T12:00:00Z';
 insert into ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to) select id,'999991',date_from,date_to from ozon_finance_ad_sync_jobs where date_from='2026-12-08';`);
 assert.equal(await one(query),"failed");
 assert.equal(await one("select details->'campaign_ids'->>0 from app_audit_events where details->>'reason'='CPO_HEADER'"),"8814954");
 assert.equal(await one("select last_error from ozon_finance_ad_sync_jobs where date_from='2026-12-08'"),null);
 await db.exec(fs.readFileSync('sql/finance_campaign_metrics.sql','utf8').split('alter table public.ozon_finance_ad_campaign_tasks')[0]);
 await db.exec('alter table ozon_finance_ad_campaign_tasks add column source_headers text[];');
 const versions=sql("20261228220000_ozon_reconcile_versions");
 await db.exec("create table if not exists ozon_finance_types(type_id text primary key,name text,description text,synced_at timestamptz)");
 await db.exec(versions);
 const claim="select ozon_type_check()";
 assert.ok(await one(claim));
 assert.equal(await one(claim),null);
 assert.equal(await one(`select ozon_type_publish(started,'[{"type_id":"41","name":"Клик"}]') from ozon_type_refresh`),1);
 assert.equal(await one(claim),null);
 const summary=await one("select ozon_reconciliation('2026-12-08','2026-12-08')");
 assert.equal(summary.services.find(x=>x.code==='41').amount,-170.01);
 assert.equal(summary.pending_days,0);
 await db.exec(`insert into ozon_finance_page_jobs values ('2026-12-03','main',gen_random_uuid(),'running',now()+interval '1 minute');
 insert into ozon_finance_sync_days(day,active_run_id,record_count) select day,run_id,1 from ozon_finance_page_jobs where day='2026-12-03';
 insert into ozon_finance_accruals(day,run_id,row_index,amount,accrued_category,raw)
 select day,active_run_id,0,-12,'ITEM','{"item_fees":{"fees":[{"fees":[{"type_id":137,"accrued":{"amount":"-10"}},{"type_id":142,"accrued":{"amount":"-2"}}]}]}}'
 from ozon_finance_sync_days where day='2026-12-03'`);
 assert.ok(await one("select ozon_type_check('2026-12-03')"));
 const mixed=await one("select ozon_reconciliation('2026-12-03','2026-12-03')");
 assert.deepEqual(mixed.services.map(x=>[x.code,x.amount,x.n_without_sku]),[['137',-10,1],['142',-2,1]]);
 await assert.rejects(db.exec("select ozon_type_publish(started,'[]') from ozon_type_refresh"),/Empty/);
 assert.equal(await one("select name from ozon_finance_types where type_id='41'"),'Клик');
 const review="select * from ozon_review_cpc('2026-12-09')";
 await db.exec(review);
 await db.exec(review);
 assert.equal(await one("select count(*)::int from ozon_cpc_review where campaign='23018681'"),1);
 const id=await one("select id::int from ozon_finance_ad_campaign_tasks where campaign_id='23018681' and day='2026-12-08'");
 const reopen=sql("20261228235000_ozon_resume_pending_reviews");
 await db.exec("update ozon_finance_ad_sync_jobs set status='complete',rediscover=true where date_from='2026-12-08'");
 const parent="select status from ozon_finance_ad_sync_jobs where date_from='2026-12-08'";
 const taskCopy=await one("select to_jsonb(t) from ozon_finance_ad_campaign_tasks t where id="+id);
 await db.exec(reopen);
 await db.exec(reopen);
 assert.equal(await one(parent),"running");
 assert.equal(await one("select rediscover from ozon_finance_ad_sync_jobs where date_from='2026-12-08'"),false);
 assert.deepEqual(await one("select to_jsonb(t) from ozon_finance_ad_campaign_tasks t where id="+id),taskCopy);
 await db.exec("update ozon_finance_ad_sync_jobs set status='complete' where date_from='2026-12-08'");
 assert.equal(await one(parent),"running","cannot complete an active daily queue");
 await db.exec("begin; update ozon_finance_ad_campaign_tasks set status='complete',metrics_ready=true where day='2026-12-08' and status<>'archived'; update ozon_finance_ad_sync_jobs set status='complete' where date_from='2026-12-08'");
 assert.equal(await one(parent),"complete","finished daily jobs still close");
 await db.exec("rollback");
 const controls=sql("20261228230000_ozon_cpc_controls");
 const failedReport='PANDA_OZON_REPORT_RETRY_V1:'+JSON.stringify({count:1,uuid:"original-csv",reason:"CSV_INVALID",retryAt:"2026-12-08T05:30:00Z"});
 await db.query("update ozon_finance_ad_campaign_tasks set status='failed',report_uuid=null,last_error=$1 where id=$2",[failedReport,id]);
 await db.exec(controls);
 await db.exec(controls);
 assert.equal(await one("select report_uuid from ozon_finance_ad_campaign_tasks where status='requested' and id="+id),"original-csv");
 assert.equal(await one("select count(*)::int from ozon_ad_replay_history where snapshot->>'last_error' like '%original-csv%'"),1);
 const submit=async (uuid,rows)=>{
   await db.exec("update ozon_finance_ad_campaign_tasks set status='requested',report_uuid='"+uuid+"',updated_at=clock_timestamp() where id="+id);
   return (await db.query("select ozon_publish_cpc($1,$2) n",[uuid,JSON.stringify([{id,campaign:'23018681',headers:['SKU','Расход'],rows}])])).rows[0].n;
 };
 const verified=sql("20261228234000_ozon_verified_ad_days");
 await db.exec(verified);
 await db.exec(verified);
 const checkStatus=()=>one("select status from ozon_finance_ad_campaign_tasks where id="+id);
 // A ready Seller allocation and a historical refresh are separate facts.
 await db.exec(`insert into ozon_finance_page_jobs
   select d,'main',gen_random_uuid(),'running',now()+interval '1 minute' from generate_series(date '2027-01-01',date '2027-01-28',interval '1 day') d;
   insert into ozon_finance_accruals(run_id,day,row_index,amount,type_id,unit_number,raw)
   select run_id,day,1,-50,'41','100011','{}' from ozon_finance_page_jobs where day>='2027-01-01';
   insert into ozon_finance_sync_days(day,active_run_id,record_count)
   select day,run_id,1 from ozon_finance_page_jobs where day>='2027-01-01';
   insert into ozon_finance_ad_sku_daily(day,campaign_id,sku,expense_rub)
   select day,'100011','100012',50 from ozon_finance_page_jobs where day>='2027-01-01';
   insert into ozon_finance_ad_sync_jobs(account_key,date_from,date_to,status)
     values ('main','2027-01-22','2027-01-27','running');
   insert into ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to,status,metrics_ready)
     select id,'100011','2027-01-22','2027-01-27','failed',false from ozon_finance_ad_sync_jobs where date_from='2027-01-22';`);
 const counted=()=>one("select count(*)::int from ozon_verified_ad_days where day between '2027-01-01' and '2027-01-28'");
 assert.equal(await counted(),22);
 await db.exec("update ozon_finance_ad_campaign_tasks set status='complete' where campaign_id='100011'");
 assert.equal(await counted(),22);
 await db.exec("update ozon_finance_ad_campaign_tasks set metrics_ready=true where campaign_id='100011'");
 assert.equal(await counted(),28);
 await db.exec("update ozon_finance_ad_campaign_tasks set status='requested' where campaign_id='100011'");
 assert.equal(await counted(),22);
 await db.exec("update ozon_finance_ad_sync_jobs set status='complete' where date_from='2027-01-22'");
 await db.exec(verified);
 assert.equal(await one("select status from ozon_finance_ad_sync_jobs where date_from='2027-01-22'"),"running");
 assert.equal(await one("select status from ozon_finance_ad_campaign_tasks where campaign_id='100011'"),"requested");
 const beforeMoney=await one("select sum(amount) from ozon_finance_accruals");
 assert.equal(await submit("original-csv",[{day,sku:"3",expense_rub:80,control:{total:81,match:false}}]),1);
 assert.equal(await one("select reason from ozon_cpc_versions where report_id='original-csv'"),"CSV_TOTAL");
 assert.equal(await one("select net::int from ozon_cpc_comparison where campaign='23018681'"),79);
 assert.equal(await checkStatus(),"failed","held CSV must not confirm an outstanding review");
 assert.ok((await one("select last_error from ozon_finance_ad_campaign_tasks where id="+id)).includes("CSV_TOTAL"));
 // Emulate the legacy publisher marking a withheld version as reviewed.
 await db.exec("update ozon_cpc_review set reviewed_at=now(),report_id='original-csv' where campaign='23018681';"+
   "update ozon_finance_ad_campaign_tasks set status='complete',metrics_ready=true,report_uuid='original-csv' where id="+id);
 await db.exec(verified);
 assert.equal(await checkStatus(),"pending");
 assert.equal(await one("select reviewed_at from ozon_cpc_review where campaign='23018681'"),null);
 assert.equal(await submit("partial",[{day,sku:"3",expense_rub:25}]),1);
 assert.equal(await one("select net::int from ozon_cpc_comparison where campaign='23018681'"),79);
 const replaced=[{day,sku:"3",expense_rub:80,gross_rub:95,adjustment_rub:-10,bonus_rub:-5}];
 assert.equal(await submit("balanced",replaced),0);
 assert.equal(await checkStatus(),"complete");
 assert.equal(await one("select report_id from ozon_cpc_review where campaign='23018681'"),"balanced");
 await db.exec("insert into ozon_finance_ad_sku_daily(day,sku,campaign_id,expense_rub,metrics_version) values ('2026-12-08','4','23018681',38,2)");
 assert.equal(await one("select net::int from ozon_cpc_comparison where campaign='23018681'"),80);
 assert.equal(await one("select missing_skus[1] from ozon_cpc_versions where report_id='balanced'"),"1");
 assert.equal(await one("select sum(amount) from ozon_finance_accruals"),beforeMoney);
 const replayPayload=JSON.stringify([{id,campaign:'23018681',headers:['SKU','Расход'],rows:replaced}]);
 await db.query("select ozon_publish_cpc('balanced',$1)",[replayPayload]);
 assert.equal(await one("select count(*)::int from ozon_cpc_versions where report_id='balanced'"),1);
 await assert.rejects(submit("invalid",replaced.concat(replaced)),/Duplicate CPC SKU/);
 assert.equal(await one("select count(*)::int from ozon_cpc_versions where report_id='invalid'"),0);
 assert.equal(await one("select net::int from ozon_cpc_comparison where campaign='23018681'"),80);
 const centMigration=sql("20261228233000_ozon_cpc_confirmed_cent");
 const withFooter=(net,total=80,sku="3",extra={})=>[{day,sku,expense_rub:net,control:{net,total,match:false,unclassified:0,...extra}}];
 assert.equal(await submit("cent-before",withFooter(79.99)),1);
 await db.exec("update ozon_cpc_review set report_id='cent-before' where campaign='23018681'");
 await db.exec(centMigration);
 await db.exec(centMigration);
 const centReport=await one("select ozon_reconciliation('2026-12-08','2026-12-08')");
 assert.equal(centReport.held,0);
 assert.equal(centReport.cpc.differences[0].rounding_rub,0.01);
 assert.equal(await one("select count(*)::int from ozon_cpc_versions where report_id like 'cent-before%'"),2);
 assert.equal(await one("select reported_rows->0->>'expense_rub' from ozon_cpc_versions where report_id='cent-before:cent-v1'"),"79.99");
 assert.equal(await one("select net::float from ozon_cpc_comparison where campaign='23018681'"),80);
 assert.equal(await submit("cent-after",withFooter(80.01)),0);
 assert.equal(await one("select rounding_rub::float from ozon_cpc_versions where report_id='cent-after'"),-0.01);
 assert.equal(await submit("cent-missing-sku",withFooter(79.99,80,"9")),1);
 assert.equal(await submit("cent-multiple",withFooter(79.99,80,"3",{multiple:true})),1);
 assert.equal(await submit("cent-disagree",withFooter(79.99,79.98)),1);
 assert.equal(await submit("cent-unclassified",withFooter(79.99,80,"3",{unclassified:-1})),1);
 assert.equal(await submit("two-cents",withFooter(79.98)),1);
 const splitRows=withFooter(79.99);
 splitRows[0].expense_rub=49.99;
 splitRows.push({day,sku:"8",expense_rub:30});
 assert.equal(await submit("cent-split",splitRows),0);
 assert.equal(await one("select expense_rub::float from ozon_finance_ad_sku_daily where campaign_id='23018681' and sku='3'"),50);
 assert.equal(await one("select net::float from ozon_cpc_comparison where campaign='23018681'"),80);
 assert.equal(await one("select sum(amount) from ozon_finance_accruals"),beforeMoney);
 const input={days:[day],awaiting:[],charges:[{day,type_id:"54",campaign:"8814954",cents:-46000,valid:true,items:[]}]};
 const daily=[{day,type_id:"54",amount:-460}];
 const promoted=new Map([["1850633902",{offer_id:"AVA-1945"}]]);
 const snapshot={day,rows:[{sku:"1850633902",expense:460}]};
 const partial=settleSeller(input,daily,promoted,[{day,rows:[{sku:"1850633902",expense:459.99}]}]);
 assert.equal(partial.split.size,0);
 assert.equal(partial.coverage.size,0);
 const priority=require("../lib/ozon/queue-priority");
 const job={id:1,date_from:day,date_to:day};
 assert.deepEqual(priority.nextBatch([job],[{job_id:1,day,date_to:day,campaign_id:"CPO_SELECTED"}],
   input.charges,"2026-12-27"),{job:1,ids:["CPO_SELECTED"]});
 for(const copies of [1,2]){
   const result=settleSeller(input,daily,promoted,Array(copies).fill(snapshot));
   assert.deepEqual([...result.split],[["AVA-1945",-460]]);
   assert.equal(result.orderCents,-46000);
 }
 console.log("PASS Seller campaign replay, old snapshot, credit, CPC/CPO, cent conservation and unknown SKU");
 }finally{await db.close()}
}
main().catch(e=>{console.error(e.message,e.detail,e.position,e.stack?.slice(0,500));process.exitCode=1});
