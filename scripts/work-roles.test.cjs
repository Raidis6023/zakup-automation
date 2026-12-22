const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const {PGlite}=require("@electric-sql/pglite");
function compile(path,imports={}){
  const js=ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const mod={};
  new Function("exports","require",js)(mod,k=>{assert.ok(imports[k],k);return imports[k]});
  return mod;
}
const nav=compile("app/ui/marketplace-navigation.ts");
const routes=compile("app/ui/workspace-breadcrumb-routes.ts",{"./marketplace-navigation":nav});
const {scopeFor,pageAllowed,apiAllowed,homeWidgets}=compile("lib/workspace/policy.ts",{"../../app/ui/workspace-breadcrumb-routes":routes});
const scope=(system_role,category_marketplace,admin_level="none")=>scopeFor({system_role,category_marketplace,admin_level,is_blocked:false});
const api=(s,path,method="GET",q="")=>apiAllowed(s,"/api/"+path,method,new URLSearchParams(q));

test("widgets and navigation stay separate from administrative privileges",()=>{
  const markets=["ozon","wildberries","yandex_market"];
  for(const level of ["none","admin","senior_admin"]){
    for(const role of ["analyst","procurement","ved","manager",...markets]){
      const cm=markets.includes(role);
      const s=scope(cm?"category_manager":role,role,level);
      assert.equal(pageAllowed(s,"/sandbox"),level!=="none");
      assert.equal(pageAllowed(s,"/manager"),role==="manager");
      assert.equal(pageAllowed(s,"/zakup/order"),role==="analyst");
      assert.equal(pageAllowed(s,"/zakup"),cm||["manager","analyst"].includes(role));
      assert.equal(pageAllowed(s,"/commercial-offers"),["ved","manager","analyst"].includes(role));
      assert.equal(pageAllowed(s,"/documents"),true);
      assert.equal(api(s,"ved-orders/123/arrival","POST"),role==="ved");
      assert.equal(api(s,"ved-orders/123","GET"),true);
      assert.equal(api(s,"ved-orders/123/excel","GET"),true);
      assert.equal(api(s,"wb/fbw/draft","POST"),role==="procurement");
      assert.equal(pageAllowed(s,"/supplies/wildberries/create"),role==="procurement");
      assert.equal(api(s,"ozon/fbo-supply","POST"),role==="procurement");
      assert.equal(api(s,"ved-tariffs","POST"),role==="ved");
      assert.equal(api(s,"manager/catalog"),role==="manager");
      assert.deepEqual(homeWidgets(s),cm?[role.replace("_","-")]:["manager","analyst"].includes(role)?["all","ozon","wildberries","yandex-market"]:[]);
      for(const [i,m] of markets.entries()){
        const market=["ozon","wb","yandex"][i];
        const slug=m.replace("_","-");
        const sales=role===m||role==="procurement"||role==="manager";
        assert.equal(pageAllowed(s,"/sales/"+slug),sales);
        assert.equal(pageAllowed(s,"/supplies/"+(i+1)),sales);
        assert.equal(pageAllowed(s,"/financier/"+slug),role===m||role==="analyst");
        assert.equal(api(s,"agents/"+market+"-finance"),role===m||["analyst","manager"].includes(role));
        assert.equal(api(s,"agents/"+market+"-finance"+(market==="ozon"?"":"-rates"),"POST"),role===m);
        assert.equal(api(s,"marketplace-heatmap","GET","market="+market),role===m);
        assert.equal(api(s,"unit-economics","GET","kind=model&model="+market+"-fbs"),role===m||["analyst","manager"].includes(role));
      }
    }
  }
  assert.deepEqual(homeWidgets(scope("category_manager","unknown")),[]);
  assert.equal(pageAllowed(scopeFor({system_role:"analyst",is_blocked:true}),"/zakup"),false);
});

test("price review requires an authorized analyst and a current calculation",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create table public.app_user_access(user_id uuid primary key,system_role text,category_marketplace text,is_blocked boolean,admin_level text);
 create table public.ozon_finance_costs(master_code text,valid_from date,unit_cost_rub numeric);
 create function public.enot_finance_import(p_actor uuid,p_data jsonb,p_apply boolean)
 returns boolean language sql as $$ select exists(select from public.app_user_access where user_id=p_actor and admin_level in ('admin','senior_admin')) $$;
 insert into public.app_user_access values
 ('00000000-0000-4000-8000-000000000001','category_manager','ozon',false,'senior_admin'),
 ('00000000-0000-4000-8000-000000000002','analyst',null,false,'none'),
 ('00000000-0000-4000-8000-000000000003','manager',null,false,'none');`);
 const schema=fs.readFileSync("supabase/migrations/20261103_ved_unit_economics_automatic_calculations.sql","utf8");
 await db.exec(schema.slice(0,schema.indexOf("CREATE TABLE IF NOT EXISTS public.unit_ved_events")));
 await db.exec("grant all on all tables in schema public to service_role;");
 await db.exec(fs.readFileSync("supabase/migrations/20261222071512_work_role_prices.sql","utf8"));
 const id=n=>"00000000-0000-4000-8000-00000000000"+n;
 await db.exec(`set role service_role;
 insert into public.unit_ved_products(id,article,name,source_type,source_version_id,ved_created_at,input_data)
 values('${id(4)}','A','A','single','${id(5)}',now(),'{}');
 insert into public.unit_ved_calculations(product_id,model,source_type,source_version_id,status,result_data)
 values('${id(4)}','ozon-fbo','single','${id(5)}','calculated','{"priceRub":50}');
 insert into public.unit_price_versions(id,owner_id,product_id,article,model,base_revision,product_revision,source_version_id,original,proposal,settings)
 values('${id(6)}','${id(1)}','${id(4)}','A','ozon-fbo',0,1,'${id(5)}','{"priceRub":50}','{"priceRub":70,"status":"calculated","missing":[]}','{"priceRub":70}');`);
 const decide=(actor,step)=>db.query("select public.unit_price_decision($1,$2,$3,null)",[id(actor),id(6),step]);
 const price=async()=> (await db.query("select result_data->>'priceRub' as price from public.unit_ved_calculations")).rows[0].price;
 await assert.rejects(decide(3,"sent"),/forbidden/);
 await decide(1,"sent");
 await assert.rejects(decide(1,"accepted"),/forbidden/);
 await assert.rejects(decide(2,"returned"),/comment required/);
 await db.exec("update public.unit_ved_products set edit_revision=2");
 await assert.rejects(decide(2,"accepted"),/stale/);
 assert.equal(await price(),"50");
 await db.exec("update public.unit_ved_products set edit_revision=1");
 await decide(2,"accepted");
 assert.equal(await price(),"70");
 await assert.rejects(decide(2,"accepted"),/forbidden/);
 await db.exec("insert into public.ozon_finance_costs values('A',current_date,10);update public.ozon_finance_costs set unit_cost_rub=12");
 assert.equal((await db.query("select count(*) as total from public.work_price_history")).rows[0].total,2);
 await db.exec("reset role; set role authenticated");
 await assert.rejects(db.query("select * from public.unit_price_versions"),/permission/);
 await assert.rejects(decide(2,"accepted"),/permission/);
 }finally{await db.close()}
});
