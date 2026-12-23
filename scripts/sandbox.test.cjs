const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");
const ts = require("typescript");
function load(path, bindings={}) {
  const js = ts.transpileModule(readFileSync(path,"utf8"), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  const out={};
  new Function("exports","require",js)(out,key=>{
    assert.ok(Object.hasOwn(bindings,key),"Unexpected import "+key);
    return bindings[key];
  });
  return out;
}

test("sandbox previews are isolated from working clients, each other and the next session",async()=>{
  const model=load("lib/ved-documents/model.ts");
  const {PreviewDrive}=load("app/sandbox/drive.ts",{"../../lib/ved-documents/model":model});
  const one=new PreviewDrive(), two=new PreviewDrive();
  const edit=one.client(true), read=one.client(false);
  const folder={op:"folder",name:"Folder"};
  await edit.loadDrive();
  await edit.change(folder);
  await assert.rejects(edit.change(folder));
  await assert.rejects(read.change({...folder,name:"other"}));
  const parent=(await edit.loadDrive()).items.find(row=>row.name==="Folder");
  await assert.rejects(edit.change({op:"move",id:parent.id,parent:parent.id,version:parent.updated}));
  const file=new File(["demo"],"sample.txt");
  await assert.rejects(read.upload(file,parent.id));
  await edit.upload(file,parent.id);
  const row=(await read.loadDrive()).items.find(f=>f.name===file.name);
  const url=read.fileUrl(row.id);
  assert.match(url,/^blob:/);
  assert.equal(await (await fetch(url)).text(),"demo");
  await read.change({op:"star",id:row.id});
  assert.ok((await read.loadDrive()).items.find(f=>f.id===row.id).star);
  const trash={op:"trash",id:parent.id,version:parent.updated};
  await assert.rejects(read.change(trash));
  await edit.change(trash);
  assert.ok(!(await read.loadDrive()).items.some(f=>f.id===row.id||f.id===parent.id));
  assert.ok(!(await two.client(true).loadDrive()).items.some(f=>f.name===file.name));
  one.dispose();
  two.dispose();
  await assert.rejects(fetch(url));
});

test("marketplace previews use local, consistent test offers and hourly events",()=>{
  const heatmap=load("lib/order-heatmap.ts");
  const {marketplaceDemo}=load("app/sandbox/marketplace-tools.ts",{
    "../../lib/order-heatmap":heatmap,
    "../../lib/repricer-decision":load("lib/repricer-decision.ts"),
  });
  const skus=new Set();
  for(const market of heatmap.markets){
    const demo=marketplaceDemo(market);
    const range={from:"2025-12-01",to:"2025-12-07",article:"",zone:"msk"};
    const {overall,selected}=demo.heatmap.read(range);
    assert.equal(selected,null);
    assert.equal(overall.hours.length,24);
    assert.ok(overall.cancellationTimes.length>0);
    assert.equal(overall.cancelled.reduce((a,b)=>a+b,0),overall.cancellationTimes.length);
    assert.notDeepEqual(demo.heatmap.read({...range,zone:"krsk"}).overall.hours,overall.hours);
    const parts=demo.offers.map(({sku,offerId})=>{
      assert(!skus.has(sku));
      skus.add(sku);
      const result=demo.heatmap.read({...range,article:sku});
      assert.deepEqual(result.overall,overall);
      assert.deepEqual(result.selected,demo.heatmap.read({...range,article:offerId.toLowerCase()}).selected);
      return result.selected;
    });
    for(const field of ["hours","cancelled"]) for(let i=0;i<24;i++)
      assert.equal(overall[field][i],parts.reduce((sum,row)=>sum+row[field][i],0));
    assert.throws(()=>demo.heatmap.read({...range,article:"missing"}),/Артикул не найден/);
    assert.throws(()=>demo.heatmap.read({...range,to:"2025-12-31"}),/30 дней/);
    const rows=demo.measure(0);
    assert.ok(rows.some(row=>row.proposal>row.sellerPrice));
    assert.ok(rows.some(row=>!row.belowTarget));
    assert.ok(rows.some(row=>row.sellerPrice===null && row.proposal===null));
    assert.notDeepEqual(rows,demo.measure(1));
    assert.deepEqual(rows,marketplaceDemo(market).measure(0));
  }
});

test("server verifies real admin status independently of role simulation",async()=>{
  for(const level of ["senior_admin","admin","none",null]){
    for(const blocked of [false,true]){
      const session={auth:{getUser:async()=>({data:{user:{id:"real-user"}}})}};
      const db={from:()=>db,select:()=>db,eq:(k,v)=>{assert.equal(k,"user_id");assert.equal(v,"real-user");return db},
        maybeSingle:async()=>({data:{admin_level:level,is_blocked:blocked}})};
      const {requireSandboxAdmin}=load("lib/sandbox/access.ts",{
        "server-only":{},react:{cache:f=>f},"next/navigation":{redirect:()=>{throw Error("denied")}},
        "../supabase/admin":{createAdminClient:()=>db},"../supabase/server":{createClient:async()=>session}
      });
      if(blocked||!["admin","senior_admin"].includes(level))await assert.rejects(requireSandboxAdmin(),/denied/);
      else assert.equal((await requireSandboxAdmin()).senior,level==="senior_admin");
    }
  }
});

test("test alerts can be delivered only once and only to an active admin",async()=>{
  const admin="00000000-0000-4000-8000-000000000001";
  const employee="00000000-0000-4000-8000-000000000002";
  let recipient,userId="sender";
  const db={from:name=>{assert.equal(name,"app_user_access");return db},select:()=>db,
    eq:(key,value)=>{if(key==="user_id")recipient=value;else{assert.equal(key,"is_blocked");assert.equal(value,false)}return db},
    in:(key,values)=>{assert.equal(key,"admin_level");assert.deepEqual(values,["admin","senior_admin"]);return db},
    maybeSingle:async()=>({data:recipient===admin?{user_id:admin}:null})};
  const {testPing}=load("app/sandbox/alerts.ts",{"@/lib/sandbox/access":{requireSandboxAdmin:async()=>({userId,db})}});
  assert.equal(await testPing(employee),0);
  assert.ok(await testPing(admin));
  assert.equal(await testPing(),0);
  userId=admin;
  assert.ok(await testPing());
  assert.equal(await testPing(),0);
});

test("history is admin-only, requires verification and rejects duplicate, stale and blocked releases",async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table public.app_user_access(user_id uuid primary key,admin_level text,is_blocked boolean);
      grant select,update on public.app_user_access to service_role;
      insert into public.app_user_access values
      ('00000000-0000-4000-8000-000000000001','senior_admin',false),
      ('00000000-0000-4000-8000-000000000002','admin',false),
      ('00000000-0000-4000-8000-000000000003','senior_admin',true);`);
    await db.exec(readFileSync("supabase/migrations/20261222042844_sandbox_feature_history.sql","utf8"));
    const advance=(n,r,s)=>db.query("select public.sandbox_transition($1,'example.v1',$2,$3)",["00000000-0000-4000-8000-00000000000"+n,r,s]);
    for(const role of ["anon","authenticated"]){
      await db.exec("set role "+role);
      await assert.rejects(advance(1,0,"verified"),/permission/);
      await assert.rejects(db.query("select * from public.sandbox_feature_history"),/permission/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    await assert.rejects(advance(2,0,"verified"),/forbidden/);
    await assert.rejects(advance(3,0,"verified"),/forbidden/);
    await assert.rejects(advance(1,0,"published"),/invalid/);
    await advance(1,0,"verified");
    await assert.rejects(advance(1,0,"published"),/stale/);
    await advance(1,1,"published");
    await advance(1,2,"disabled");
    await assert.rejects(advance(1,3,"published"),/invalid/);
    await assert.rejects(db.query("delete from public.sandbox_feature_history"),/permission/);
    assert.equal((await db.query("select count(*) from public.sandbox_feature_history")).rows[0].count,3);
  }finally{await db.close()}
});
