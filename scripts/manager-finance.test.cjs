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
  assert.equal(ratio(p.advertising,p.revenue),.075);
  assert.equal(total(reports.map(r=>r.totals)).profit,110);
  assert.equal(products(reports.slice(1),{"00123":"Справочник"})[0].name,"Справочник");
  assert.equal(ratio(1,0),null);
});

test("Возврат в Руководство сохраняет только готовую сводку текущего сеанса", () => {
  const { readReportView, saveReportView, clearReportView } = require("../app/manager/report-session");
  const view = {
    snapshot: { reports: sample(), period, points: [], catalog: { names: {}, catalogIncomplete: false } },
    table: { abc: true, query: "Товар", sort: { col: 7, dir: 1 } },
    selected: ["revenue", "orders"], stack: true,
  };
  saveReportView("a", view);
  assert.equal(readReportView("a"), view);
  assert.equal(readReportView("b"), undefined);
  saveReportView("a", { ...view, snapshot: { ...view.snapshot, partial: true } });
  saveReportView("a", { ...view, snapshot: { ...view.snapshot, reports: [] } });
  assert.equal(readReportView("a"), view);
  saveReportView("b", view);
  assert.equal(readReportView("a"), undefined);
  clearReportView();
  assert.equal(readReportView("b"), undefined);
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
    assert.equal(book.getWorksheet("Сводка").getCell(5,subset.length+2).value,total(subset.map(r=>r.totals)).profit);
    assert.equal(book.getWorksheet("Товары").getCell("A2").value,"00123");
    assert.equal(book.getWorksheet("Товары").getCell(2,4+subset.length).value,products(subset,{})[0].revenue);
    for(const market of markets){
      const sheet=book.getWorksheet(labels[market]);
      if(!sheet)continue;
      assert.equal(sheet.getCell("G2").fill.fgColor.argb,"FFD8E4BC");
      assert.equal(sheet.getCell("H2").fill.fgColor.argb,"FFB8CCE4");
    }
  }
});
