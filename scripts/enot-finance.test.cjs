const {PGlite}=require('@electric-sql/pglite');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const actor='11111111-1111-1111-1111-111111111111';
const ts=require('typescript');
const vm=require('node:vm');
function loadTS(source) {
 const context={exports:{}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 return context.exports;
}
function testLedger() {
 const wb=readFileSync('app/api/agents/wb-finance/route.ts','utf8');
 const {groupFinancial}=loadTS(readFileSync('lib/wb/logistics.mjs','utf8')+'\n'+
   wb.slice(wb.indexOf('type FinanceLine'),wb.indexOf('async function access'))+
   wb.slice(wb.indexOf('type Rate='),wb.indexOf('const FINANCE_KEY')).replace('function groupFinancial','export function groupFinancial'));
 const {mergeEnotPrices}=loadTS(readFileSync('lib/enot-finance.ts','utf8'));
 const start='2026-09-01', code='EX0001';
 const price=(day,amount)=>({master_code:code,valid_from:day,unit_cost_rub:amount});
 const rates=mergeEnotPrices([{master_code:code,valid_from:start,cost_cents:900,mayak_cents:990,version:2}],
   [price(start,3),price('2026-09-12',5)],[price(start,1),price('2026-09-13',0)]).reverse();
 assert.equal(rates[0].cost_cents,500);assert.equal(rates[0].mayak_cents,0);assert.equal(rates[2].version,2);
 const line=(rrDate,quantity,returned=false,enotFbs=false)=>({rrDate,nmId:42,docTypeName:returned?'Возврат':'Продажа',quantity,forPay:10*quantity,enotFbs});
 const run=rows=>groupFinancial(rows,[{nm_id:'42',valid_from:start,cost_cents:0,mayak_cents:0}],new Map([['42',rates]]))[0];
 const r=run([line(start,2),line(start,1,true),line('2026-09-12',1),line('2026-09-13',1)]);
 assert.equal(r.cogs,13);assert.equal(r.mayak_expense,3);assert.equal(r.preliminary_result,14);
 const shipment=run([{...line(start,1),deliveryAmount:1,deliveryService:'4.25'}]);
 assert.equal(shipment.delivery,4.25);
 assert.equal(shipment.preliminary_result,1.75);
 assert.equal(run([line(start,1,false,true)]).mayak_expense,0);
 assert.equal(run([line('2026-08-10',1)]).preliminary_result,null);
}
async function test(){
 testLedger();
 const db=new PGlite();
 try {
 await db.exec(`
 create role anon; create role authenticated; create role service_role bypassrls;
 create table public.app_user_access(user_id uuid, admin_level text, is_blocked boolean);
 insert into public.app_user_access values('${actor}','admin',false);
 create table public.products(id serial primary key,offer_id text,master_code text,is_active boolean);
 create table public.yandex_products(like public.products including all);
 create table public.ozon_finance_sku_map(account_key text,offer_id text,master_code text);
 create table public.marketplace_listings(id serial primary key,account_key text,marketplace text,external_id text,master_code text,is_active boolean);
 create table public.ozon_finance_costs(master_code text,valid_from date,unit_cost_rub numeric(18,4), updated_at timestamptz, primary key(master_code,valid_from));
 create table public.ozon_finance_mayak(like public.ozon_finance_costs including all);
 create table public.wb_finance_unit_rates(nm_id text,valid_from date,cost_cents bigint,mayak_cents bigint);
 create table public.yandex_finance_rates(master_code text,valid_from date,cost_cents bigint,mayak_cents bigint);
 insert into public.products(offer_id,master_code,is_active) values ('single','EX0002',true);
 insert into public.yandex_products(offer_id,master_code,is_active) values ('retired',null,true),('alias',null,true),('conflict','EX0010',true);
 insert into public.ozon_finance_costs values('EX0001','2026-08-01',2,null),('EX0001','2026-10-01',5,null);
 grant all on all tables in schema public to service_role;
 `);
 await db.exec(readFileSync('supabase/migrations/20261221141500_enot_finance_history.sql','utf8'));
 await db.exec('set role service_role');
 const call=async (data,apply=true)=>(await db.query("select public.enot_finance_import($1,$2::jsonb,$3) as r",[actor,JSON.stringify(data),apply])).rows[0].r;
 const all=async sql=>(await db.query(sql)).rows;
 const input={start:'2026-09-01',rates:[{code:'EX0001',cost:300,mayak:0},{code:'EX0002',cost:600,parts:[{base:'EX0001',qty:2}]}],links:[
 {m:'ozon',article:'single',item:'single',code:'EX0001',previous:'EX0002',hidden:false},
 {m:'ym',article:'alias',item:'alias',code:'EX0001',hidden:false},
 {m:'ym',article:'retired',item:'retired',code:null,hidden:true},
 {m:'ym',article:'conflict',item:'conflict',code:'EX0001',hidden:false},
 {m:'wb',article:'single',item:'123',code:'EX0001',hidden:false}]};
 const preview=await call(input,false); assert.equal(preview.saved,false);
 assert.equal((await all('select * from public.enot_finance_links')).length,0);
 assert.equal((await all('select master_code from products'))[0].master_code,'EX0002');
 assert.deepEqual((await call(input)).skipped,['ym · conflict']);
 assert.equal((await call(input)).repeated,true);
 assert.equal((await all('select master_code from products'))[0].master_code,'EX0001');
 await db.exec("update yandex_products set is_active=true where offer_id='retired'");
 assert.equal((await all("select is_active from yandex_products where offer_id='retired'"))[0].is_active,false);
 const costs=async()=> (await all("select unit_cost_rub from ozon_finance_costs where master_code='EX0002' order by valid_from")).map(r=>Number(r.unit_cost_rub));
 assert.deepEqual(await costs(),[6,10]);
 await db.exec("insert into wb_finance_unit_rates values ('123','2026-09-11',400,null)");
 assert.deepEqual(await costs(),[6,8,10]);
 await db.exec("insert into yandex_finance_rates values ('EX0001','2026-11-01',600,20)");
 assert.deepEqual(await costs(),[6,8,10,12]);
 await assert.rejects(call({...input,rates:[input.rates[0],{...input.rates[1],cost:700}]}));
 assert.deepEqual(await costs(),[6,8,10,12]);
 if(process.argv[2]){
  const batch=JSON.parse(readFileSync(process.argv[2],'utf8'));
  console.log(await call(batch,false));
  const summary=await call(batch);
  assert.deepEqual(summary.different,[]);
  assert.equal((await call(batch)).repeated,true);
 }
 await db.exec(`
 reset role;
 insert into products(offer_id,master_code,is_active) values
  ('913','00H8K5',true),('913-old','00H8K5',false),('914','00HEO4',true),('other','OTHER1',true);
 insert into marketplace_listings(account_key,marketplace,external_id,master_code,is_active)
  values('main','wildberries','314883391','00M5RC',true),('main','yandex_market','вак пак 10',null,true);
 insert into yandex_products(offer_id,master_code,is_active) values
  ('ДЖ-Тул-4',null,true),('Газ 400 мл.','OTHER2',true),('CT6243','00MHZA',true);
 insert into ozon_finance_costs values ('00H8K5','2026-08-01',280,null),('00H8K5','2026-12-24',320,null);
 insert into ozon_finance_mayak values ('00H8K5','2026-09-01',7,null);
 `);
 const archiveMigration=readFileSync('supabase/migrations/20261222101000_enot_archive.sql','utf8');
 await db.exec(archiveMigration);
 await db.exec('set role service_role');
 const archived=await all('select master_code,price_source from enot_archive where restored_at is null');
 assert.deepEqual(archived.map(a=>a.master_code).sort(),["00GQ88","00H8K5","00HEO4","00IXNV","00J3RU","00J9VT","00JFZS","00JM3R","00JS7Q","00JYBP","00KAJN","00M5RC","00MHZA","00O730","00OJAY","00P7QU","010F10","01R8GM","01REKL","01RKOK","01WNZQ","01ZW37","020276","0212V0","0218YZ","021F2Y"]);
 assert.equal(archived.filter(a=>a.price_source==='История').length,9);
 const inserted=await all("select master_code,unit_cost_rub from ozon_finance_costs join enot_archive using(master_code) where valid_from='2026-09-01'");
 assert.deepEqual(Object.fromEntries(inserted.map(r=>[r.master_code,Number(r.unit_cost_rub)])),
   {'00H8K5':300,'00HEO4':300,'00JM3R':600,'00JS7Q':600,'00JFZS':600,'00J3RU':600,'00JYBP':600,'00IXNV':600,'00J9VT':600,'00M5RC':57,'00MHZA':76});
 const saved=async()=> (await all("select unit_cost_rub from ozon_finance_costs where master_code='00H8K5' order by valid_from")).map(r=>Number(r.unit_cost_rub));
 assert.deepEqual(await saved(),[280,300,320]);
 assert.equal(Number((await all("select unit_cost_rub from ozon_finance_mayak where master_code='00H8K5'"))[0].unit_cost_rub),7);
 await db.exec("update yandex_products set is_active=true,master_code=null where offer_id='CT6243'; update products set is_active=true where master_code='00H8K5'");
 assert.equal((await all("select * from yandex_products where is_active and offer_id in ('CT6243','ДЖ-Тул-4')")).length,0);
 assert.equal((await all("select master_code from yandex_products where offer_id='CT6243'"))[0].master_code,'00MHZA');
 assert.equal((await all("select * from yandex_products where is_active and offer_id='Газ 400 мл.'")).length,1);
 assert.equal((await all("select * from marketplace_listings where not is_active and enot_archive_code is not null")).length,2);
 assert.equal((await all("select * from products where is_active and master_code='00H8K5'")).length,0);
 assert.equal((await all("select * from products where is_active and master_code='OTHER1'")).length,1);
 await db.exec("update enot_archive set restored_at=now() where master_code in ('00H8K5','00J3RU','00M5RC')");
 assert.deepEqual((await all("select offer_id from products where is_active and master_code='00H8K5'")).map(r=>r.offer_id),['913']);
 assert.equal((await all("select * from marketplace_listings where is_active and master_code='00M5RC'")).length,1);
 assert.equal((await all("select * from yandex_products where is_active and offer_id='ДЖ-Тул-4'")).length,1);
 assert.deepEqual(await saved(),[280,300,320]);
 console.log('ENOT: transaction, history, aliases, archive and rollups OK');
 } finally {await db.close();}
}
test().catch(e=>{console.error(e.message,e.where,e.detail,e.position);process.exitCode=1});
