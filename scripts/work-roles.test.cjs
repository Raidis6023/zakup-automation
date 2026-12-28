const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const {PGlite}=require("@electric-sql/pglite");
function compile(path,imports={}){
  const js=ts.transpileModule(fs.readFileSync(path,"utf8"),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const mod={};
  new Function("exports","require",js)(mod,k=>{if(k.endsWith(".css"))return {default:{}};assert.ok(imports[k],k);return imports[k]});
  return mod;
}
const nav=compile("app/ui/marketplace-navigation.ts");
const routes=compile("app/ui/workspace-breadcrumb-routes.ts",{"./marketplace-navigation":nav});
const {scopeFor,pageAllowed,apiAllowed,homeWidgets}=compile("lib/workspace/policy.ts",{"../../app/ui/workspace-breadcrumb-routes":routes});
const scope=(system_role,category_marketplace,admin_level="none")=>scopeFor({system_role,category_marketplace,admin_level,is_blocked:false});
const api=(s,path,method="GET",q="")=>apiAllowed(s,"/api/"+path,method,new URLSearchParams(q));

test("management can read Ozon chart days without access to financial settings",()=>{
  const path="agents/ozon-finance";
  const day="from=2026-12-16&to=2026-12-16&compact=1";
  for(const admin of ["none","admin","senior_admin"]){
    const head=scope("manager",null,admin);
    assert.ok(api(head,path,"GET",day));
    assert.ok(!pageAllowed(head,"/financier/ozon"));
    for(const method of ["POST","PATCH","DELETE"]) assert.ok(!api(head,path,method,day));
    for(const q of [day+"&mode=settings",day+"&mode=rateHistory",day+"&mode=managers",
      day+"&compact=1",day+"&to=2026-12-17",day.replace("to=2026-12-16","to=2026-12-17"),
      "compact=1",day.replace("compact=1","compact=0")]) assert.ok(!api(head,path,"GET",q),q);
    for(const other of [path+"/settings","agents/wb-finance","agents/yandex-finance"])
      assert.ok(!api(head,other,"GET",day));
    assert.ok(!api({...head,permissions:{management:0}},path,"GET",day));
  }
  const logistics=scope("procurement");
  assert.ok(!api(logistics,path,"GET",day));
  assert.ok(api({...logistics,permissions:{management:1}},path,"GET",day));
  assert.ok(!api(scope("category_manager","wildberries"),path,"GET",day));
  assert.ok(!api(scopeFor({system_role:"manager",is_blocked:true}),path,"GET",day));
});

test("category managers see heatmap and repricer in the sandbox sidebar only",()=>{
  const React=require("react");
  const {renderToStaticMarkup}=require("react-dom/server");
  const preview=compile("app/sandbox/preview.ts",{"../ui/workspace-breadcrumb-routes":routes,"../ui/marketplace-navigation":nav});
  const empty=()=>null;
  let work, sandbox;
  const Shell=compile("app/WorkspaceShell.tsx",{
    "./ui/TableColumns":{default:empty},
    "./QuickAccess":compile("app/QuickAccess.tsx",{react:React,"react/jsx-runtime":require("react/jsx-runtime"),"next/link":{default:"a"}}),
    react:React, "react/jsx-runtime":require("react/jsx-runtime"),
    "next/link":{default:"a"}, "next/navigation":{usePathname:()=>sandbox?"/sandbox":"/"},
    "./WorkAccess":{useWork:()=>work}, "@/lib/workspace/policy":{pageAllowed},
    "./sandbox/preview":preview, "./sandbox/session":{useSandbox:()=>sandbox,EnvironmentSwitch:()=>"environment-switch",SandboxToolbar:empty,SandboxHeader:empty},
    "./ui/marketplace-navigation":nav, "./ui/workspace-breadcrumb-routes":routes,
    "./messenger/notifications":{useMessengerNotifications:()=>({unread:0}),MessengerToast:empty},
    "./HomeHeaderIcons":{HomeTasksIcon:empty}, "./ui/sidebar-scroll":{}, "./ui/sidebar-motion":{},
    ...Object.fromEntries(["HomeHeaderActions","HomeRightPanel","WorkspaceCompanyLogo","EmeraldSidebarIcon","ui/Breadcrumbs"]
      .map(name=>["./"+name,{default:empty}])),
  }).default;
  function links(user,role){
    work=user;
    sandbox=role?{role}:null;
    const html=renderToStaticMarkup(React.createElement(Shell));
    assert.equal(html.includes("Быстрый доступ"),Boolean(role));
    assert.equal(html.includes("environment-switch"),user.admin,"switch visibility on first render");
    return [...html.matchAll(/<nav id="workspace-market-[^"]+"[^>]*>([\s\S]*?)<\/nav>/g)]
      .flatMap(m=>[...m[1].matchAll(/href="([^"]+)"/g)].map(link=>link[1]));
  }
  for(const {slug} of nav.MARKETPLACES){
    const hrefs=nav.marketplaceSections(slug).map(s=>nav.marketplaceHref(slug,s.path));
    const cm=scope("category_manager",slug,"admin");
    const working=["/sales/","/financier/","/supplies/"].map(prefix=>prefix+slug);
    assert.deepEqual(links(cm),working);
    assert.deepEqual(links(scope("category_manager",slug)),working);
    assert.deepEqual(links(cm,slug),hrefs.map(preview.previewHref));
    for (const section of ["heatmap","repricer"]) {
      const href=nav.marketplaceHref(slug,section);
      const tool=preview.marketplaceTool(href);
      assert.equal(tool.market.slug,slug);
      assert.equal(tool.section,section);
      assert.equal(preview.marketplaceTool(href+"/settings"),null);
      for (const role of preview.previewRoles) {
        assert.equal(preview.visibleInPreview(role.value,href),role.value==="all"||role.value===slug);
      }
    }
    assert.ok(hrefs.every(href=>pageAllowed(cm,href)));
  }
  const analyst=scopeFor({system_role:"analyst",is_blocked:false,permissions:{"ozon.heatmap":1}});
  assert.ok(links(analyst).includes("/heatmap/ozon"));
});

test("sandbox menu destinations mount the correct isolated tool for admins and the selected KM",()=>{
  const React=require("react");
  const {renderToStaticMarkup}=require("react-dom/server");
  const shared={"../ui/workspace-breadcrumb-routes":routes,"../ui/marketplace-navigation":nav};
  const preview=compile("app/sandbox/preview.ts",shared);
  const demo=compile("app/sandbox/marketplace-tools.ts",{
    "../../lib/order-heatmap":compile("lib/order-heatmap.ts"),
    "../../lib/repricer-decision":compile("lib/repricer-decision.ts"),
  });
  let role,path;
  const Screen=compile("app/sandbox/PreviewScreen.tsx",{
    ...shared,react:React,"react/jsx-runtime":require("react/jsx-runtime"),
    "next/navigation":{usePathname:()=>path},
    "./session":{useSandbox:()=>({role,generation:0,drive:{client:()=>({})}})},
    "./marketplace-tools":demo,"./preview":preview,
    "../ui/PageHeader":{default:()=>null},"../ui/ButtonLink":{default:()=>null},
    "../ved/documents/Drive":{default:()=>null},
    "../order-heatmap/HeatmapPage":{default:props=>props.preview.read && "map-"+props.market},
    "../ozon/repricer/RepricerPilot":{default:props=>props.canRun && "price-"+props.preview.measure(0)[0].sku},
  }).default;
  for(const {slug} of nav.MARKETPLACES){
    for(const section of ["heatmap","repricer"]){
      path=preview.previewHref(nav.marketplaceHref(slug,section));
      const expected=section==="heatmap"?"map-"+slug:"price-"+demo.marketplaceDemo(slug).offers[0].sku;
      for(role of ["all",slug]) assert.ok(renderToStaticMarkup(React.createElement(Screen)).includes(expected));
      role=slug==="ozon"?"wildberries":"ozon";
      assert.ok(!renderToStaticMarkup(React.createElement(Screen)).includes(expected));
    }
  }
});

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

test("saved restrictions apply to aliases, API, widgets and market scope",()=>{
  const a=scopeFor({system_role:"analyst",is_blocked:false,permissions:{
    documents:0,offers:0,orders:0,management:1,purchase:1,widgets:0,"ozon.financier":0,"wildberries.sales":1
  }});
  for(const path of ["/ved/documents","/documents","/ved-orders/42","/ved/orders","/commercial-offers","/zakup/order","/financier/1"])
    assert.equal(pageAllowed(a,path),false,path);
  assert.equal(pageAllowed(a,"/manager"),true);
  assert.equal(pageAllowed(a,"/sales/wildberries"),true);
  assert.deepEqual(homeWidgets(a),[]);
  assert.equal(api(a,"agents/ozon-finance","GET","mode=settings"),false);
  for(const path of ["ved-documents","ved-commercial-offers","ved-orders/42"])
    assert.equal(api(a,path),false,path);
  const cm=scopeFor({system_role:"category_manager",is_blocked:false,category_marketplace:"ozon",
     permissions:{"ozon.financier":1,"wildberries.financier":2,analytics:0}});
  assert.equal(api(cm,"agents/ozon-finance","POST"),false);
  assert.equal(api(cm,"agents/wb-finance"),false);
  assert.equal(api(cm,"unit-economics/prospective","PATCH"),false);
  assert.deepEqual(homeWidgets(cm),["ozon"]);
  assert.equal(pageAllowed(cm,"/manager"),false);
  const logistics=scopeFor({system_role:"procurement",is_blocked:false,permissions:{"wildberries.supplies":1,registry:1}});
  assert.equal(pageAllowed(logistics,"/supplies/wildberries/create"),false);
  assert.equal(api(logistics,"wb/fbw/draft","POST"),false);
  assert.equal(api(logistics,"wb/supplies"),true);
  assert.equal(pageAllowed(logistics,"/ved/registry"),true);
  assert.equal(api(logistics,"ved-registry","POST"),false);
});

test("role history is private, senior only and rejects stale saves or excessive rights",async()=>{
  const db=new PGlite();
  const senior="01000000-0000-4000-8000-000000000001",regular=senior.slice(0,-1)+"2";
  try{
    await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
      create table public.app_user_access(user_id uuid primary key,system_role text,category_marketplace text,admin_level text,is_blocked boolean);
      grant select,update on public.app_user_access to service_role;
      insert into public.app_user_access values ('${senior}','analyst',null,'senior_admin',false),('${regular}','analyst',null,'admin',false);`);
    await db.exec(fs.readFileSync("supabase/migrations/20261222080758_workspace_role_policy.sql","utf8"));
    const save=(actor,rev,p,role="analyst")=>db.query("select public.work_role_save($1,$2,$3,$4)",[actor,role,rev,JSON.stringify(p)]);
    await db.exec("set role authenticated");
    await assert.rejects(save(senior,0,{documents:0}),/permission denied/);
    await assert.rejects(db.query("select * from public.work_role_access"),/permission denied/);
    await db.exec("set role service_role");
    await assert.rejects(save(regular,0,{documents:0}),/forbidden/);
    for(const p of [{admin:1},{documents:2},{"ozon.financier":2},{management:4},{sku:"1"}])
      await assert.rejects(save(senior,0,p),/invalid permission/);
    await assert.rejects(save(senior,0,{management:1},"category_manager"),/invalid permission/);
    await save(senior,0,{documents:0});
    const users=async()=>(await db.query("select * from public.work_role_access")).rows;
    for(const row of await users())assert.equal(api(scopeFor(row),"ved-documents"),false);
    await assert.rejects(save(senior,0,{widgets:0}),/stale policy/);
    await save(senior,1,{});
    for(const row of await users())assert.equal(api(scopeFor(row),"ved-documents"),true);
    const history=await db.query("select * from public.work_role_history order by revision");
    assert.equal(history.rows.length,2);
    assert.deepEqual(history.rows[1].previous,{documents:0});
    assert.equal(history.rows[1].actor,senior);
    await db.query("update public.app_user_access set is_blocked=true where user_id=$1",[senior]);
    await assert.rejects(save(senior,2,{orders:0}),/forbidden/);
  }finally{await db.close()}
});
test("SKU status writes are restricted by working role even for administrators",()=>{
  for (const role of ["manager","procurement","ved","marketing","category_manager"])
    assert.equal(api(scope(role,undefined,"senior_admin"),"sku-list/status","POST"),false);
  assert.equal(api(scope("analyst"),"sku-list/status","POST"),true);
  for(const market of ["ozon","wildberries","yandex_market"])
    assert.equal(api(scope("category_manager",market),"sku-list/status","POST"),true);
});
