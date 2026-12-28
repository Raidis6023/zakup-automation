const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const {PGlite}=require("@electric-sql/pglite");
const read=file=>fs.readFileSync(file,"utf8");
const id=n=>"10000000-0000-0000-0000-"+String(n).padStart(12,"0");
const [a,b,blocked,analyst,o,other,first,second,foreign]=[1,2,3,4,5,6,7,8,9].map(id);

async function database(){
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table app_profiles(id uuid primary key, first_name text,last_name text);
      create table work_role_access(user_id uuid,system_role text,is_blocked boolean,permissions jsonb);
      create table ved_orders(id uuid primary key,workflow_status text,created_by_name text,
        ved_responsible_user_id uuid,ved_responsible_name text,china_archive_reason text,
        updated_at timestamptz not null default now());
      create table ved_order_items(id uuid primary key,ved_order_id uuid,position_sort integer,
        our_article_snapshot text,product_name_snapshot text,status text,moq_review_status text default 'not_required',
        characteristics_confirmed_at timestamptz default now(),order_terms_confirmed_at timestamptz default now(),
        characteristics_confirmed_by_user_id uuid,order_terms_confirmed_by_user_id uuid);
      insert into app_profiles values ('${a}','Анна','А'),('${b}','Борис','Б'),('${blocked}','В','В'),('${analyst}','Г','Г');
      insert into work_role_access values ('${a}','ved',false,null),('${b}','ved',false,'{"orders":2}'),
        ('${blocked}','ved',true,null),('${analyst}','analyst',false,null);
      insert into ved_orders(id,workflow_status,created_by_name) values ('${o}','sent_to_ved','Автор'),
        ('${other}','ved_in_work','Импорт внешних заказов');
      insert into ved_order_items(id,ved_order_id,our_article_snapshot) values
        ('${first}','${o}','AA'),('${second}','${o}','BB'),('${foreign}','${other}','XX');
    `);
    await db.exec("alter table ved_order_items add column order_quantity int default 2, add column chinese_article_snapshot text default 'C', add column photo_url text default 'img', add column units_per_carton_snapshot int default 2, add column carton_volume_m3_snapshot numeric default 1, add column carton_weight_kg_snapshot numeric default 1, add column cartons int default 1, add column moq_quantity int default 1, add column unit_price_cny numeric default 1; update ved_order_items set product_name_snapshot='Товар'");
    const approvals=read("supabase/migrations/20261112_ved_two_preparation_confirmations.sql");
    await db.exec(approvals.slice(approvals.indexOf("CREATE OR REPLACE FUNCTION public.get_ved_order_handoff_readiness")));
    const readiness=async()=> (await db.query("select public.get_ved_order_handoff_readiness($1) r",[o])).rows[0].r;
    assert.equal((await readiness()).ready,true);
    const migration=read("supabase/migrations/20261228170100_ved_order_responsibility.sql");
    await db.exec(migration);await db.exec(migration);
    const get=async sql=>(await db.query(sql)).rows;
    const version=async(order=o)=>(await get("select updated_at::text v from ved_orders where id='"+order+"'"))[0].v;
    const take=(actor,name)=>db.query("update ved_orders set workflow_status='ved_in_work',ved_responsible_user_id=$1,ved_responsible_name=$2 where id=$3",[actor,name,o]);
    const act=async (action,user=a,next=null,items=[],reason=null,v=null,order=o)=>
      db.query("select ved_order_decide($1,$2,$3,$4,$5,$6,$7)",[order,user,v||await version(order),action,next,items,reason]);
    await assert.rejects(take(null,"тест ВЭД"),/определить/);
    await assert.rejects(take(a,"Не тот"),/определить/);
    await take(a,"Анна А");
    for(const next of [blocked,analyst,a])await assert.rejects(act("assign",a,next),/действующего/);
    await assert.rejects(act("assign",analyst,b),/Недостаточно/);
    await assert.rejects(act("assign",a,b,[],null,null,other),/недоступен/);
    const stale=await version();
    await act("assign",a,b,[],"Смена");
    await assert.rejects(act("assign",b,a,[],null,stale),/изменился/);
    await assert.rejects(act("return",a,null,[first],"цена"),/ответственный/);
    await assert.rejects(act("return",b,null,[first]," \n "),/напишите/);
    for(const items of [[],[first,foreign],[first,first]])await assert.rejects(act("return",b,null,items,"цена"),/позици/);
    await act("return",b,null,[first],"Уточнить цену");
    await assert.rejects(act("return",b,null,[second],"ещё"),/недоступен/);
    await assert.rejects(db.query("update ved_order_items set unit_price_cny=400 where id=$1",[second]),/возвращённые позиции/);
    await assert.rejects(db.query("delete from ved_order_items where id=$1",[second]),/зафиксирован/);
    const events=await get("select action,actor_id,previous_id,next_id,positions,reason from ved_order_decisions order by id");
    assert.deepEqual(events.map(x=>x.action),["take","assign","return"]);
    assert.equal(events[1].previous_id,a);assert.equal(events[1].next_id,b);
    assert.equal(events[2].actor_id,b);assert.equal(events[2].positions[0].id,first);
    assert.equal(events[2].reason,"Уточнить цену");
    assert.deepEqual((await get("select characteristics_confirmed_at is not null c,order_terms_confirmed_at is not null t from ved_order_items order by id")),
      [{c:false,t:false},{c:true,t:true},{c:true,t:true}]);
    assert.equal((await get("select workflow_status s from ved_orders where id='"+o+"'"))[0].s,"returned_for_edit");
    await db.exec(`
      alter table ved_orders add column created_at timestamptz default '2026-12-31 16:59:59+00',
        add column created_by_user_id uuid default '${analyst}',add column preparation_department text default 'procurement',
        add column order_number text,add column first_sent_to_ved_at timestamptz,add column china_plan_vehicle text,
        add column transport_mode text,add column transport_variant text,add column calculation_scenario text,add column selected_capacity_m3 numeric;
      update ved_orders set order_number='AVD-746' where id='${other}';
      insert into ved_orders(id,workflow_status,created_at) values ('${id(10)}','draft','2026-11-02');
    `);
    const numbering=read("supabase/migrations/20261228200000_ved_draft_numbers.sql");
    await db.exec(numbering);
    await db.exec(numbering);
    const numbers=async()=>get("select draft_number n,order_number avd from ved_orders order by id");
    assert.deepEqual(await numbers(),[{n:'ЗК-2026-0002',avd:null},{n:null,avd:'AVD-746'},{n:'ЗК-2026-0001',avd:null}]);
    const row=async()=> (await get("select * from ved_draft_overview where id='"+o+"'"))[0];
    const totals=await row();
    assert.equal(totals.positions,2);
    assert.equal(totals.ready_positions,1);
    assert.equal(+totals.cost_cny,4);
    assert.equal(+totals.volume_m3,2);
    assert.equal(+totals.weight_kg,2);
    assert.equal((await get("select weight_kg from ved_draft_overview where id='"+id(10)+"'"))[0].weight_kg,null);
    await db.exec(`
      update ved_order_items set carton_weight_kg_snapshot=null,unit_price_cny=null where id='${first}';
      update ved_orders set draft_title='Садовый инструмент',draft_number='OVERRIDE' where id='${o}';
      update ved_orders set workflow_status='cancelled' where id='${id(10)}';
      insert into ved_orders(id,workflow_status) values ('${id(11)}','draft');
      insert into ved_orders(id,workflow_status,created_at) values ('${id(12)}','draft','2026-12-31 17:00:00+00');
    `);
    assert.equal((await row()).weight_kg,null);
    assert.equal((await row()).cost_cny,null);
    assert.deepEqual((await numbers()).slice(-2).map(r=>r.n),['ЗК-2026-0003','ЗК-2027-0001']);
    await db.exec("update ved_order_items set carton_weight_kg_snapshot=1,unit_price_cny=1 where id='"+first+"'");
    assert.equal((await get("select has_table_privilege('authenticated','ved_draft_overview','select') ok"))[0].ok,false);
    const pending=await readiness();
    assert.equal(pending.ready,false);assert.deepEqual(pending.problem_items.map(x=>x.item_id),[first]);
    await db.query("update ved_order_items set characteristics_confirmed_at=now() where id=$1",[first]);
    assert.equal((await readiness()).ready,false);
    await db.query("update ved_order_items set order_terms_confirmed_at=now() where id=$1",[first]);
    assert.equal((await readiness()).ready,true);
    await db.query("update ved_orders set workflow_status='sent_to_ved' where id=$1",[o]);
    await take(a,"Анна А");
    await act("return",a,null,[first,second],"Обе позиции");
    assert.equal((await row()).draft_number,'ЗК-2026-0002');
    assert.equal((await row()).draft_title,'Садовый инструмент');
    assert.equal((await row()).ready_positions,0);
    console.log("PASS annual Krasnoyarsk numbering, backfill, imported AVD, return, totals and missing fields");
    assert.equal((await readiness()).problem_items.length,2);
    await db.query("update ved_orders set workflow_status='production_confirmed',order_number='AVD-749' where id=$1",[o]);
    assert.deepEqual((await numbers())[0],{n:"ЗК-2026-0002",avd:"AVD-749"});
    assert.equal(await row(),undefined);
    await db.exec("set role authenticated");
    await assert.rejects(db.exec("select * from ved_order_decisions"),/permission denied/);
    await assert.rejects(db.exec("select ved_order_manager(null)"),/permission denied/);
    console.log("PASS VED manager, transfers, role checks, import exclusion, comment, concurrency, item scope, history");
  }finally{await db.close()}
}

async function titles(){
  const {createClient}=require("@supabase/supabase-js");
  let access={user:{id:analyst},canEdit:false},requests=0;
  const client=createClient("https://test.invalid","test",{auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      requests++;
      const params=new URL(url).searchParams;
      assert.equal(params.get("created_by_user_id"),"eq."+analyst);
      assert.equal(params.get("id"),"eq."+o);
      assert.equal(params.get("draft_title"),requests===1?"is.null":"eq.Прошлое");
      assert.match(params.get("or"),/workflow_status.eq.returned_for_edit/);
      assert.equal(params.get("china_archive_reason"),"is.null");
      const patch=JSON.parse(init.body);
      assert.deepEqual(Object.keys(patch).sort(),["draft_title","updated_at"]);
      assert.equal(patch.draft_title,"Инструменты");
      return Response.json(requests===1?{id:o}:null);
    }}});
  const deps={"next/cache":{revalidatePath(){}},
    "@/lib/procurement/access":{readProcurementAccess:async()=>access},
    "@/lib/supabase/admin":{createAdminClient:()=>client}};
  const out={};
  new Function("exports","require",ts.transpileModule(read("app/zakup/order/draftActions.ts"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText)(out,k=>deps[k]);
  assert.match(await out.renameDraft(o,null,"Инструменты"),/прав/);
  access.canEdit=true;
  assert.match(await out.renameDraft(o,null,"x".repeat(101)),/Проверьте/);
  assert.equal(requests,0);
  assert.equal(await out.renameDraft(o,null," Инструменты "),"");
  assert.match(await out.renameDraft(o,"Прошлое","Инструменты"),/изменён/);
  assert.equal(requests,2);
  console.log("PASS draft naming guards, creator scope, stale titles and immutable numbers");
}
async function route(){
  const source=read("app/api/ved-orders/[id]/take-in-work/route.ts");
  const calls=[];
  const result={data:{workflow_status:"sent_to_ved",updated_at:"2026-12-28T01:00:00Z"}};
  const db={from:()=>({select:()=>({eq:()=>({maybeSingle:()=>result})})}),
    rpc:(fn,p)=>{calls.push([fn,p]);return {data:fn==="ved_order_manager"?"Анна А":{ok:true}}}};
  const who={id:a,scope:{role:"ved"},db};
  const mod={exports:{}};
  const deps={"@/lib/workspace/server":{workActor:()=>who},"@/lib/workspace/policy":{level:()=>2},
    "@/lib/usage/server":{recordBusiness(){}}, "next/cache":{revalidatePath(){}}};
  new Function("exports","require",ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(mod.exports,k=>deps[k]);
  const post=()=>mod.exports.POST(new Request("https://example.test/",{method:"POST",
    headers:{origin:"https://example.test",host:"example.test"},
    body:JSON.stringify({action:"take",version:result.data.updated_at,actorName:"подмена",actorUserId:b})}),{params:Promise.resolve({id:o})});
  assert.equal((await post()).status,200);
  assert.deepEqual(calls.at(-1),["take_ved_order_in_work",{p_order_id:o,p_actor_name:"Анна А",p_actor_user_id:a,p_actor_role:"ved"}]);
  who.scope.role="analyst";assert.equal((await post()).status,403);
  who.scope.role="ved";result.data.created_by_name="Импорт внешних заказов";
  assert.equal((await post()).status,404);
  assert.equal(calls.length,2);
  console.log("PASS VED acceptance uses signed-in actor, ignores supplied identity");
}
function panel(){
  const React=require("react"),{renderToStaticMarkup}=require("react-dom/server");
  const deps={"react":React,"react/jsx-runtime":require("react/jsx-runtime"),
    "next/navigation":{useRouter:()=>({})},"./ui/Button":{default:"button"},"./VedOrderReview.module.css":{default:{}}};
  const mod={exports:{}};
  new Function("exports","require",ts.transpileModule(read("app/VedTakeInWorkPanel.tsx"),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX
  }}).outputText)(mod.exports,k=>deps[k]);
  const show=(status,canEdit,actor,events=[])=>renderToStaticMarkup(React.createElement(mod.exports.default,{
    order:{id:o,workflow_status:status,ved_responsible_user_id:a},items:[],canEdit,review:{actor,events,people:[]}
  }));
  assert.match(show("sent_to_ved",true,a),/Взять в работу/);
  assert.doesNotMatch(show("sent_to_ved",true,a),/<input/);
  assert.match(show("ved_in_work",true,a),/Вернуть позиции аналитику/);
  assert.doesNotMatch(show("ved_in_work",true,b),/Вернуть позиции аналитику/);
  assert.equal(show("ved_in_work",false,analyst),"");
  assert.doesNotMatch(show("production_confirmed",true,a),/Вернуть позиции аналитику/);
  const returned=show("returned_for_edit",false,analyst,[{id:1,action:"return",actor_name:"Анна",
    reason:"Уточнить цену",created_at:"2026-12-28T00:00:00Z",positions:[{id:first,article:"SKU-1"}]}]);
  assert.match(returned,/Уточнить цену/);assert.match(returned,/SKU-1/);assert.doesNotMatch(returned,/<button/);
  console.log("PASS VED order controls, owner-only return, analyst remarks");
}
panel();
route().then(titles).then(database).catch(e=>{console.error(e);process.exitCode=1});
