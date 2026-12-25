const { test } = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const ExcelJS = require("exceljs");

// Compile only the modules under test, with the same TypeScript version as the site.
require.extensions[".ts"] = (mod, filename) => {
  const source = fs.readFileSync(filename,"utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }}).outputText;
  mod._compile(js, filename);
};
const { products, byDay, total, ratio, previous, markets, labels } = require("../app/manager/report");
const { ozonReport, wbReport, yandexReport, loadReport } = require("../app/manager/markets");
const { buildWorkbook } = require("../app/manager/workbook");
const period = { from:"2026-12-01", to:"2026-12-02" };
const base = { master_code:"00123", name:"Товар", manager:"КМ", article:"SKU1" };
function sample() {
  const ozon = ozonReport({
    missing_days:[], ads_covered:true, unallocated_amount:-1.05,
    advertising:{ finance_total:-20, partial_performance_total:10 },
    rows:[{...base, name:"Товар Озона", offer_id:"O1", revenue:200, estimated_result:72,
      advertising_amount:-20,performance_ad_expense:10, order_count:8,buyout_units:6,
      details:[{name:"Хранение",amount:-5}], data_gaps:[]}]
  });
  const wb = wbReport({
    daily:[],unallocated_financial:-4,ads:{coverage:"cached_complete",items:[]},storage:{coverage:"cached_complete"},
    rows:[{...base,nm_id:"9991",gross_retail:100,preliminary_result:20, order_count:3, buyouts:2,
      allocated_storage:1,allocated_ad:14, missing_rates:[]}]
  });
  const yandex = yandexReport({
    daily:[],advertisingPartial:{total:false,article:false},
    totals:{income:10000,result:2305,advertising:600,storage:100,orders:4,buyouts:3,common:200},
    rows:[{...base,income:10000,result:2505,advertising:600,orders:4,buyouts:3,storage:100,expenses:{},dataGaps:[]}]
  });
  return [ozon,wb,yandex];
}
test("ЕНОТ, перевод копеек, ДРР от общей выручки и корректировки ровно один раз",()=>{
  const reports=sample();
  const [p]=products(reports,{});
  assert.equal(p.code,"00123");
  assert.equal(p.name,"Товар Озона");
  assert.equal(p.managers.wb,"—");
  assert.equal(p.profit,117.05);
  assert.equal(p.revenue,400);
  assert.equal(p.storage,7);
  assert.equal(p.buyouts,11);
  assert.equal(ratio(p.advertising,p.revenue),.10);
  assert.equal(total(reports.map(r=>r.totals)).profit,110);
  assert.equal(products(reports.slice(1),{"00123":"Справочник"})[0].name,"Справочник");
  assert.equal(ratio(1,0),null);
});

test("Возврат в Руководство сохраняет только готовую сводку текущего сеанса", () => {
  const { readReportView, reportChartForDay, saveReportView, clearReportView } = require("../app/manager/report-session");
  const today = "2026-12-24";
  const view = {
    snapshot: { reports: sample(), period, points: [], catalog: { names: {}, catalogIncomplete: false } },
    table: { abc: true, query: "Товар", sort: { col: 7, dir: 1 } },
    chartDay: today, selected: ["orders", "buyouts"], stack: true,
  };
  const defaults = { selected: ["revenue", "profit"], stack: false };
  assert.deepEqual(reportChartForDay(undefined, today), defaults);
  saveReportView("a", view);
  assert.equal(readReportView("a"), view);
  assert.deepEqual(reportChartForDay(readReportView("a"), today), { selected: view.selected, stack: true });
  assert.deepEqual(reportChartForDay(readReportView("a"), "2026-12-25"), defaults);
  assert.equal(readReportView("b"), undefined);
  saveReportView("a", { ...view, snapshot: { ...view.snapshot, partial: true } });
  saveReportView("a", { ...view, snapshot: { ...view.snapshot, chartUnavailable: true } });
  saveReportView("a", { ...view, snapshot: { ...view.snapshot, reports: [] } });
  assert.equal(readReportView("a"), view);
  saveReportView("b", view);
  assert.equal(readReportView("a"), undefined);
  clearReportView();
  assert.equal(readReportView("b"), undefined);
});
test("Включение Озона и смена дат не оставляют прежнюю таблицу под новыми фильтрами",()=>{
  const { visibleReport } = require("../app/manager/report-session");
  const pair = {key:"pair",period,reports:sample().slice(1)};
  const active = ["wb","yandex"];
  assert.equal(visibleReport(pair,"all",period,markets),undefined);
  assert.equal(visibleReport(pair,"other",period,["ozon","wb"]),undefined);
  assert.equal(visibleReport(pair,"earlier",previous(period),active),undefined);
  assert.equal(visibleReport(pair,"refresh",period,active),pair);
  const fresh = {key:"all",period,reports:sample(),chartUnavailable:true};
  assert.equal(visibleReport(fresh,"all",period,markets),fresh);
  assert.equal(visibleReport(fresh,"retry",period,markets),undefined);
});

test("Руководство загружает каждый день Ozon с рабочими правами и суммирует три площадки",async t=>{
  const { dailyOzon } = require("../app/manager/daily-ozon");
  const { scopeFor, apiAllowed } = require("../lib/workspace/policy");
  const scope = scopeFor({system_role:"manager",is_blocked:false,permissions:{widgets:0}});
  const days = [];
  t.mock.method(globalThis,"fetch",async url=>{
    const {pathname,searchParams:q} = new URL(url,"https://test.invalid");
    assert.equal(pathname,"/api/agents/ozon-finance");
    assert.equal(q.get("compact"),"1");
    assert.equal(q.get("from"),q.get("to"));
    assert.ok(apiAllowed(scope,pathname,"GET",q));
    days.push(q.get("from"));
    return Response.json({ok:true,missing_days:[],advertising:{finance_total:-5},
      rows:[{offer_id:"O1",order_count:4,buyout_units:3,revenue:120,estimated_result:32,
        cogs:40,mayak_expense:2,packing_expense:1,advertising_amount:-5}]});
  });
  const range = {from:"2026-12-16",to:"2026-12-22"};
  const points = await dailyOzon(range,new AbortController().signal,"manager-test");
  assert.deepEqual(days.sort(),Array.from({length:7},(_,i)=>"2026-12-"+(16+i)));
  assert.equal(points.length,7);
  const other = points.map(({day})=>({day,v:{orders:2,buyouts:1,advertising:3}}));
  for (const {v} of byDay([points,other,other],range)) {
    assert.equal(v.orders,8);
    assert.equal(v.buyouts,5);
    assert.equal(v.advertising,11);
  }
});

test("Раздельные ABC по площадкам и непривязанные товары",()=>{
  const reports=sample();
  for(const report of reports){
    const item=report.items[0];
    const amounts=report.market==="wb"?[5,15,80]:[80,15,5];
    report.items=amounts.map((revenue,i)=>({...item,code:String(i),revenue}));
  }
  const rows=products(reports,{});
  assert.deepEqual(rows.map(r=>r.ranks.ozon),["A","B","C"]);
  assert.deepEqual(rows.map(r=>r.ranks.wb),["C","B","A"]);
  for(const report of reports) report.items=[{...report.items[0],code:null,article:"same"}];
  assert.equal(products(reports,{}).length,3);
  assert.equal(products([reports[1]],{})[0].ranks.ozon,undefined);
});
test("Пропуски не заменяются нулём, период сравнения равной длины",()=>{
  const reports=sample();
  reports[1].items[0].profit=null;
  assert.equal(products(reports,{})[0].profit,null);
  const point={day:period.from,v:{profit:10,advertising:2},composition:{profit:10,advertising:3}};
  const daily=byDay([[point],[point]],period);
  assert.equal(daily[0].v.profit,20);
  assert.equal(daily[0].composition.advertising,6);
  assert.equal(daily[1].v.profit,null);
  assert.deepEqual(previous(period),{from:"2026-11-29",to:"2026-11-30"});
});
test("Неполный период и отказ в доступе не выдают фиктивные итоги",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({...period,partial_coverage:true,to:period.from}));
  await assert.rejects(loadReport("yandex",period),/Период/);
  globalThis.fetch.mock.mockImplementation(async()=>Response.json({error:"Нет прав"},{status:403}));
  await assert.rejects(loadReport("wb",period),/Нет прав/);
});
test("Все семь выборок XLSX, порядок листов, числа, оформление, без скрытых площадок",async()=>{
  for(let mask=1;mask<=7;mask++){
    const subset=sample().filter((_,i)=>mask & (1<<i));
    const bytes=await buildWorkbook(subset,period,{}).xlsx.writeBuffer();
    const book=await new ExcelJS.Workbook().xlsx.load(bytes);
    assert.deepEqual(book.worksheets.map(s=>s.name),["Сводка",...subset.map(s=>labels[s.market]),"Товары"]);
    assert.equal(book.getWorksheet("Сводка").getCell(5,subset.length+2).value?.result??book.getWorksheet("Сводка").getCell(5,subset.length+2).value,total(subset.map(r=>r.totals)).profit);
    assert.equal(book.getWorksheet("Товары").getCell("A2").value,"00123");
    assert.equal(book.getWorksheet("Товары").getCell(2,4+subset.length).value?.result??book.getWorksheet("Товары").getCell(2,4+subset.length).value,products(subset,{})[0].revenue);
    for(const market of markets){
      const sheet=book.getWorksheet(labels[market]);
      if(!sheet)continue;
      assert.equal(sheet.getCell("G2").fill.fgColor.argb,"FFD8E4BC");
      assert.equal(sheet.getCell("H2").fill.fgColor.argb,"FFB8CCE4");
    }
  }
});
test("WB: доли распределяют только общую часть, сумма и прибыль сохраняются",()=>{
  const {promotionAllocation}=require("../lib/wb/invoice-allocation");
  const items=[{nm_id:1,spend:1},{nm_id:2,spend:2}];
  for(const complete of [false,true]){
    const ads=promotionAllocation(101.02,items,new Map([["1",5]]),complete,true);
    assert.equal(ads.state,complete?"confirmed":"provisional");
    assert.equal(ads.attributed("1"),38.67);
    assert.equal(ads.attributed("2"),67.35);
    assert.equal(ads.attributed("3"),complete?0:null);
    const invoice=106.02;
    const rows=[1,2].map(n=>({nm_id:String(n),gross_retail:500,preliminary_result:500-(n===1?5:0)-ads.split.get(String(n)),allocated_ad:ads.attributed(String(n)),missing_rates:[]}));
    const report=wbReport({daily:[],rows,advertising_booked:invoice,ads:{coverage:complete?"cached_complete":"cached_partial",items},unallocated_financial:0,storage:{coverage:"cached_complete"}});
    assert.equal(report.totals.advertising,invoice);
    assert.equal(report.totals.profit,893.98);
  }
  assert.equal(promotionAllocation(5,[],new Map(),false,true).state,"pending");
  assert.equal(promotionAllocation(5,items,new Map(),false,false).split.size,0);
  for(let i=1;i<=150;i++){
    const split=promotionAllocation(i/100,items,new Map(),true,true).split;
    assert.equal([...split.values()].reduce((a,v)=>a+Math.round(v*100),0),i);
  }
});
test("Разделяем оперативные расходы и начисления, изолируем неполную прибыль",()=>{
  const reports=sample();
  assert.equal(reports[0].campaignSpend,10);
  assert.equal(reports[0].totals.advertising,20);
  const {profitCoverage,comparable}=require("../app/manager/report");
  reports[1].items.push({...reports[1].items[0],profit:null});
  reports[1].incomparable=["profit"];
  assert.deepEqual(profitCoverage(reports),{count:4,known:3,partial:110});
  assert.equal(comparable(reports,reports).profit,null);
  assert.equal(comparable(reports,reports).revenue,400);
});

test("WB: сверка без открытого браузера, повторы и неизменность версий",async()=>{
  const { PGlite } = require("@electric-sql/pglite");
  const {promotionAllocation}=require("../lib/wb/invoice-allocation");
  const {invoiceVersion,reconcileInvoices}=require("../lib/wb/invoice-versions");
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table public.wb_finance_ad_daily(snapshot_day date,nm_id bigint,spend numeric(18,2));
      create table public.wb_finance_ad_snapshots(snapshot_day date primary key);
      grant select on public.wb_finance_ad_daily,public.wb_finance_ad_snapshots to service_role;
      alter role service_role bypassrls;
      insert into wb_finance_ad_daily values ('2026-12-16',1,2.25);
      insert into wb_finance_ad_snapshots values ('2026-12-16');`);
    const sql=fs.readFileSync("supabase/migrations/20261218170000_wb_invoice_allocations.sql","utf8");
    await db.exec(sql);
    await db.exec(sql);
    await db.exec("set role service_role");
    const from="2026-12-16",to="2026-12-17";
    const client={
      rpc:async (name,args)=>({data:(await db.query("select * from public."+name+"($1,$2)",[args.p_from,args.p_to])).rows}),
      from:()=>({upsert:async rows=>{
        for(const row of rows)await db.query(
          "insert into wb_invoice_allocations("+Object.keys(row).join(",")+") values ("+
          Object.keys(row).map((_,i)=>"$"+(i+1)).join(",")+") on conflict(digest) do nothing",Object.values(row));
        return {};
      }}),
    };
    const direct=new Map([["3",5]]);
    const alloc=promotionAllocation(100,[{nm_id:1,spend:2.25}],direct,false,true);
    const v=invoiceVersion(from,to,105,100,direct,alloc);
    await client.from().upsert([v]);
    await reconcileInvoices(client,from,to);
    const versions=async()=>(await db.query("select * from wb_invoice_allocations order by created_at")).rows;
    assert.equal((await versions()).length,1);
    await db.exec(`reset role;insert into wb_finance_ad_daily values ('2026-12-17',2,6.75);
      insert into wb_finance_ad_snapshots values ('2026-12-17');set role service_role;`);
    await reconcileInvoices(client,to,to);
    await reconcileInvoices(client,to,to);
    const list=await versions();
    assert.equal(list.length,2);
    assert.equal(list[0].state,"provisional");
    assert.deepEqual(list[0].split_cents,{"1":10000});
    assert.equal(list[1].state,"confirmed");
    assert.deepEqual(list[1].split_cents,{"1":2500,"2":7500});
    assert.deepEqual(list[1].direct_cents,{"3":500});
    assert.equal(list[0].booked_cents,list[1].booked_cents);
    await assert.rejects(db.exec("update wb_invoice_allocations set booked_cents=0"));
    await assert.rejects(db.exec("delete from wb_invoice_allocations"));
    await db.exec("reset role;set role authenticated");
    await assert.rejects(db.exec("select * from public.wb_invoice_rechecks('2026-12-16','2026-12-17')"));
  }finally{await db.close()}
});

test("Сопоставление только по SKU, неоднозначный ЕНОТ остаётся без изменения",()=>{
 const {resolveFinanceSku,splitSellerClicks}=require('../lib/ozon/finance-attribution');
 const map=resolveFinanceSku([{sku:'123',offer_id:'old',master_code:null},{sku:'456',offer_id:'keep',master_code:'other'}],
  [{sku:'123',offer_id:'new',master_code:'A'},{sku:'456',offer_id:'wrong',master_code:'B'}],[]);
 assert.equal(map.get('123').offer_id,'new');
 assert.equal(map.get('456').offer_id,'keep');
 const charges=['a','b'].map(day=>({day,type_id:'41',amount:-1.01}));
 const spend=['123','456'].map((sku,i)=>({day:i?'b':'a',sku,expense:i?111:5}));
 const split=splitSellerClicks(charges,spend,map,new Set(['a','b']),-202);
 assert.deepEqual([...split],[['new',-1.01],['keep',-1.01]]);
 assert.deepEqual([...splitSellerClicks(charges,spend,map,new Set(['b']),-202)],[['keep',-1.01]]);
 const {invoiceStart}=require('../lib/wb/invoice-allocation');
 assert.equal(invoiceStart('2026-11-01'),'2026-10-26');
 assert.equal(invoiceStart('2026-11-02'),'2026-11-02');
});

test("ЯМ · один неполный день не скрывает весь SKU, общие расходы вычитаются один раз",async()=>{
  const {dailyProfitLedger}=require("../lib/yandex/finance-profit");
  const {profitCoverage}=require("../app/manager/report");
  const ledger=dailyProfitLedger();
  ledger.add([{article:"A",result:null}],40);
  assert.equal(ledger.total(),null);
  ledger.add([{article:"A",result:1012},{article:"B",result:-9}],20);
  assert.equal(ledger.total(),943);
  const report=sample()[2];
  report.items=[{...report.items[0],profit:null,dailyProfit:ledger.article("A")/100},
    {...report.items[0],article:"B",profit:-0.09,dailyProfit:-0.09}];
  report.adjustment=-0.60;
  assert.deepEqual(profitCoverage([report]),{count:2,known:1,partial:9.43});
  report.deliveryGaps=[{day:"2026-12-01",orderId:"100",article:"A",reason:"Нет даты",status:""}];
  const book=await buildWorkbook([report],period,{});
  assert.equal(book.getWorksheet("ЯМ · сверка доставок").getCell("B2").value,"100");
  report.incomparable=["revenue"];
  assert.equal(profitCoverage([report]).partial,null);
});

test("ЯМ · упаковка только по подтверждённой передаче, без дублей",()=>{
  const {packingEvidence}=require("../lib/yandex/report-evidence");
  const {financialReport}=require("../lib/yandex/finance-profit");
  const order={order_id:"123",item_id:"1",article:"A",quantity:2,order_date:period.from,fulfillment:"fbs",status:"CANCELLED_UNKNOWN"};
  const fact={id:"123",business:"2",shop:"3",sku:"A",day:period.from,program:"FBS",transferred:2,status:"Невыкуп принят"};
  const matches=(facts,orders=[order])=>packingEvidence(facts,orders)("123","A");
  assert.ok(matches([fact]));
  assert.ok(matches([{...fact,status:"Отменён",shipment:period.from}]));
  assert.ok(!matches([fact,fact]));
  assert.ok(!matches([fact],[order,order]));
  for(const mod of [{transferred:null},{status:"Отменён"},{transferred:1},{program:"FBY"},{sku:"B"},{day:period.to}]){
    assert.ok(!matches([{...fact,...mod}]));
  }
  const calc=orders=>financialReport([],period.from,period.to,[],[],orders,true).rows[0];
  assert.equal(calc([order]).packing,null);
  const shipped={...order,packingBasis:"shipment"};
  assert.equal(calc([shipped,shipped]).packing,4000);
  assert.equal(calc([{...shipped,status:"CANCELLED_IN_PROCESSING"}]).packing,0);
});

test("ЯМ · переименование SKU не теряет невыкуп FBS только при однозначном ЕНОТ",()=>{
  const {packingEvidence}=require("../lib/yandex/report-evidence");
  const order={order_id:"123",article:"old",quantity:1,order_date:period.from};
  const fact={id:"123",business:"2",shop:"3",sku:"new",day:period.from,program:"FBS",transferred:1,status:"Невыкуп передан вам"};
  const links=["old","new"].map(offer_id=>({offer_id,master_code:"code"}));
  const matches=(facts,orders=[order],codes=links)=>packingEvidence(facts,orders,codes)("123","old");
  assert.ok(matches([fact]));
  assert.ok(!matches([fact],[order],[]));
  assert.ok(!matches([fact],[order],[links[0],{...links[1],master_code:"different"}]));
  assert.ok(!matches([fact],[order],[...links,{...links[1],master_code:"different"}]));
  assert.ok(!matches([fact],[order,{...order,article:"new"}]));
  assert.ok(!matches([fact,{...fact,sku:"another"}]));
  for(const change of [{transferred:2},{program:"FBY"},{day:period.to},{shop:""},{id:"321"}]){
    assert.ok(!matches([{...fact,...change}]));
  }
});

test("ЯМ · HTTP 403 из одного магазина не блокирует второй, ошибки 500 видны",async t=>{
  const secrets=require.resolve("../lib/integrations/secrets");
  const prev=require.cache[secrets],orig=global.fetch;
  t.after(()=>{global.fetch=orig;if(prev)require.cache[secrets]=prev;else delete require.cache[secrets];});
  require.cache[secrets]={exports:{getIntegrationSecret:async()=>"test"}};
  const {repairBatch}=require("../lib/yandex/cancellation-repair");
  const archives=[];
  const db={rpc:async()=>({data:[{id:"11",business:"5"},{id:"12",business:"5"}]}),
    from:name=>({upsert:async rows=>{if(name==="ym_cancellation_evidence")archives.push(...rows);return {};}})};
  global.fetch=async url=>url.includes("/businesses/")?Response.json({orders:[11,12].map(orderId=>({
    orderId,campaignId:orderId+10,status:"CANCELLED",programType:"FBS"
  }))}):url.includes("/21/")?new Response(null,{status:403}):Response.json({result:{orders:[{id:12,status:"CANCELLED_IN_DELIVERY"}]}});
  const run=()=>repairBatch(db,period.from,period.to,"",new AbortController().signal,true);
  const page=await run();
  assert.equal(page.denied.length,1);assert.equal(page.confirmed,1);
  assert.deepEqual(archives.map(x=>x.order_id),["12"]);
  global.fetch=async()=>new Response(null,{status:403});
  assert.deepEqual((await run()).denied,["заказы бизнеса 5"]);
  global.fetch=async()=>new Response(null,{status:500});
  await assert.rejects(run,/HTTP 500/);
});
test('Ozon: quantities, dated cost, refund-only day, daily advertising and xlsx',async()=>{
 const {realize}=require('../lib/ozon/realized');
 const {reconciledDays}=require('../lib/ozon/finance-attribution');
 const cost=[{valid_from:'2026-10-01',unit_cost_rub:105},{valid_from:'2026-11-01',unit_cost_rub:125}];
 const actual=realize([{rate_day:'2026-10-15',sold:0,returned:1}],cost,[{valid_from:'2026-10-01',unit_cost_rub:2}]);
 const pair=realize([{rate_day:'2026-10-15',sold:1,returned:0},{rate_day:'2026-10-15',sold:0,returned:1}],cost,[{valid_from:'2026-10-01',unit_cost_rub:2}]);
 assert.deepEqual([pair.net,pair.cogs,pair.mayak],[0,0,0]);
 assert.equal(actual.net,-1);assert.equal(actual.cogs,-105);assert.equal(actual.mayak,-2);
 assert.equal(realize([{rate_day:null,sold:0,returned:1}],cost,[]).cogs,null);
 const days=new Set(['a','b']),links=new Map([['1',{offer_id:'OK'}]]);
 const checked=reconciledDays(days,[...days].map(day=>({day,type_id:'41',amount:-250})),
   [{day:'a',sku:'1',expense:100},{day:'b',sku:'1',expense:250}],links);
 assert.deepEqual([...checked],['b']);
 const r=sample()[0];const x=r.items[0];
 Object.assign(x,{cost:90,mayak:6,costUnit:15,mayakUnit:1,ozonBasis:{basis:[{sold:7,returned:1,cost:15,freight:1}],allocated_seller_ppc:-10}});
 x.details["Начисления Ozon, ₽"]=178;x.details["Упаковка FBS, ₽"]=0;
 const book=await new ExcelJS.Workbook().xlsx.load(await buildWorkbook([r],period,{}).xlsx.writeBuffer());
 const sheet=book.getWorksheet("Озон");
 assert.equal(sheet.getCell("K2").formula,"7-1");
 assert.equal(sheet.getCell("N2").formula,"ROUND(K2*O2,2)");
 assert.equal(sheet.getCell("F2").formula,"ROUND(W2-N2-P2-X2+(-10),2)");
 assert.equal(sheet.getCell("F2").result,72);
 assert.equal(book.getWorksheet("Сводка").getCell("B5").formula,"ROUND(B13+B14,2)");
});

test("Ozon partial CPC consumes only published linked spend, once",()=>{
 const {splitSellerClicks}=require('../lib/ozon/finance-attribution');
 const charges=[{day:"d",type_id:"41",amount:-100}];
 const links=new Map([["a",{offer_id:"item"}]]);
 const partial=(value,published=true)=>[...splitSellerClicks(charges,
   [{day:"d",sku:"a",expense:value},{day:"d",sku:"unknown",expense:10}],
   links,new Set(),-10000,new Set(published?["d"]:[]))];
 assert.deepEqual(partial(32.45),[["item",-32.45]]);
 assert.deepEqual(partial(92),[]);
 assert.deepEqual(partial(25,false),[]);
});

test("one period statement, two campaigns, direct debit and balancing adjustment",()=>{
 const {parsePromotion,promotionTotals,promotionSplit}=require("../lib/ozon/promotion-period");
 const data=[["Период: 01.12.2026 - 02.12.2026"],["SKU","Инструмент","ID кампании","Расход, ₽"],
   [123456,"Оплата за клик",12,15.004],[123456,"Оплата за клик",13,9.003]];
 const parsed=parsePromotion(data);
 assert.equal(parsed.to,"2026-12-02");
 assert.throws(()=>parsePromotion([...data,data[2]]));
 const amount=promotionTotals(parsed.rows)[0].expense;
 const split=()=>promotionSplit(new Map([["O1",amount]]),new Map([["O1",-4]]));
 assert.equal(split().get("O1"),-20.01);
 assert.deepEqual(split(),split());
 const report=sample()[0];
 report.sharedExpenses=[{name:"Расходы",amount:-21.06},{name:"Перенос",amount:20.01}];
 const book=buildWorkbook([report],period,{});
 const sheet=book.getWorksheet("Озон");
 const cell=book.getWorksheet("Сводка").getCell("B14");
 assert.equal(cell.result,-1.05);
 assert.equal(sheet.getCell(4,sheet.columnCount).result,-1.05);
 assert.ok(cell.formula.includes("Озон"));
});

test("Ozon allocated expense remains in provisional profit even without a rate",()=>{
 const {profitCoverage}=require('../app/manager/report');
 const report=sample()[0], first=report.items[0];
 report.items.push({...first,article:'missing',code:null,profit:null,ozonBasis:{allocated_seller_ppc:0}});
 const before=profitCoverage([report]);
 report.adjustment+=435.07;
 report.items[1].ozonBasis.allocated_seller_ppc=-435.07;
 report.items[1].details={"Начисление · Реклама по отчёту Ozon за период, ₽":-435.07};
 assert.deepEqual(profitCoverage([report]),before);
 assert.equal(before.known,1);
 const book=buildWorkbook([report],period,{});
 const cell=book.getWorksheet('Сводка').getCell('B20');
 assert.match(cell.formula,/SUMIF/);
 assert.equal(cell.result,before.partial);
 report.items[1].profit=10-435.07;
 assert.equal(profitCoverage([report]).partial,Math.round((before.partial+10)*100)/100);
 report.items[0].profit=report.items[1].profit=null;
 assert.equal(profitCoverage([report]).partial,null);
});

test("promotion import checks admin, retries safely and never replaces a different statement",async()=>{
 const file="app/admin/scheduler/sales-history/promotion-action.ts";
 const js=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 let admin=false,stored=null,calls=0;
 const table={async insert(value){calls++;if(stored)return {error:{code:"23505"}};stored=value;return {error:null}},
  select(){return this},eq(){return this},async single(){return {data:stored,error:null}}};
 const mod={};
 new Function("exports","require",js)(mod,path=>path.endsWith("/import-access")?{canImportSalesHistory:async()=>admin}:
   path.endsWith("/admin")?{createAdminClient:()=>({from:()=>table})}:require("../lib/ozon/promotion-period"));
 const statement={from:"2020-01-01",to:"2020-01-03",rows:[1,2].map(n=>({sku:"123456",kind:"click",campaign:String(n),expense:n}))};
 assert.equal((await mod.importPromotion(statement)).ok,false);
 assert.equal(calls,0);
 admin=true;
 assert.equal((await mod.importPromotion(statement)).ok,true);
 assert.equal((await mod.importPromotion({...statement,rows:[...statement.rows].reverse()})).ok,true);
 assert.equal((await mod.importPromotion({...statement,rows:statement.rows.slice(0,1)})).ok,false);
 assert.equal(stored.rows.length,2);
});

test("Ozon: превышение CPC переносится один раз, разница остаётся в общих расходах",()=>{
 const {splitSellerClicks}=require('../lib/ozon/finance-attribution');
 const links=new Map([['12345',{offer_id:'one'}],['22222',{offer_id:'two'}]]);
 const day='2026-12-01',ledger=[{day,type_id:'41',amount:-100}];
 const rows=[{day,sku:'12345',expense:76},{day,sku:'22222',expense:25.01}];
 const calc=()=>splitSellerClicks(ledger,rows,links,new Set(),-10000,new Set([day]));
 const sum=[...calc().values()].reduce((a,b)=>a+b,0);
 assert.equal(sum,-101.01);
 assert.equal(Math.round((-100-sum)*100),101);
 assert.deepEqual([...calc()],[...calc()]);
 assert.equal(splitSellerClicks([],rows,links,new Set(),0,new Set([day])).size,0);
});
test("Ozon: отчёт оплаты за заказ не добавляет столбец оплаты за клик",()=>{
 const {orderSpend}=require('../lib/ozon/campaign-metrics');
 assert.deepEqual(orderSpend('SKU;Расход («Оплата за клик»), ₽;Расход, ₽\n12345;123;45,25\n12345;10;0,75'),[{sku:'12345',expense:46}]);
 assert.throws(()=>orderSpend('SKU;Расход («Оплата за клик»), ₽\n12345;10'));
 assert.throws(()=>orderSpend('SKU;Расход, ₽\n;10'));
 assert.doesNotMatch(require('node:fs').readFileSync('app/api/agents/ozon-finance/route.ts','utf8'),/ozon_promotion_periods|promotionSplit/);
});
