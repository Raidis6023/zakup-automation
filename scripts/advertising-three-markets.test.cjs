const assert=require("node:assert/strict");
const {test}=require("node:test");
const ts=require("typescript");
const {readFileSync}=require("node:fs");
function load(name,imports={},extra=""){
 const src=readFileSync(name,"utf8")+extra;
 const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const output={};
 new Function("require","exports",js)(key=>imports[key]??require(key),output);
 return output;
}
const finance=load("lib/yandex/finance.ts");
const profit=load("lib/yandex/finance-profit.ts",{"./finance":finance});
const review=load("lib/yandex/advertising-review.ts",{"./finance":finance});
const parser=load("lib/yandex/finance-parser.ts",{"./finance":finance},"\nexport {promotionColumns};");
const day="2026-12-17";
test("ЯМ · скидка совместной акции и баннеры одной кампании объясняют только сопоставимые расходы",()=>{
 const shows="Буст продаж, оплата за показы",banner="Товарные баннеры";
 const line=(sheet,paid,amount,discount,id=12)=>{
  const parse=parser.promotionColumns({A:"Оплата, ₽",B:"Скидка за участие в совместных акциях",C:"Номер кампании",D:"ID рекламодателя"},sheet);
  return {source:"expense",sheet,amount,serviceDate:day,...parse({A:paid,B:discount,C:id,D:10})};
 };
 const data=[line(shows,95,500,90),line(shows,3,300),line(banner,2,200)];
 const check=lines=>review.advertisingReview(lines,day,day,"service",[{day,kind:"shows",cost:10000}]);
 const show=rows=>check(rows).days.find(r=>r.sheet===shows);
 assert.equal(check(data).service,1000);
 assert.equal(show(data).joint,9000);
 assert.equal(show(data).banners,200);
 assert.equal(show(data).residual,0);
 assert.equal(show([...data.slice(0,2),line(banner,2,200,undefined,13)]).residual,200);
 assert.equal(show([...data.slice(0,2),line(banner,3,300)]).residual,200);
 assert.equal(show([line(shows,100,500)]).residual,9500);
});
const row={source:"expense",sheet:"Буст продаж, оплата за продажи",orderId:"test",orderDate:"2026-12-15",
 article:"test",serviceDate:day,allocation:"sku",amount:382120};
test("service dates retain cross-period Yandex promotions without modifying orders or unrelated fees",()=>{
 const input=[row,{...row,sheet:"Доставка покупателю",amount:500}];
 const total=mode=>profit.financialReport(review.attributeAdvertising(input,mode),day,day,[],[],[],true).totals;
 assert.equal(total("service").advertising,382120);
 assert.equal(total("service").marketplaceExpenses,382120);
 assert.equal(total("order").advertising,0);
 assert.equal(row.orderDate,"2026-12-15");
 const r=review.advertisingReview(input,day,day,"service",[]);
 assert.equal(r.order,0);assert.equal(r.service,382120);assert.equal(r.reasons[0].count,1);
});
test("unknown Yandex discounts remain unknown, explicit points and bonuses explain the discrepancy once",()=>{
 const cols=parser.promotionColumns({A:"Стоимость услуги без скидок",B:"Оплата баллами",C:"Оплата бонусами"});
 const show={...row,sheet:"Буст продаж, оплата за показы",amount:44576,orderId:""};
 const summary=info=>review.advertisingReview([{...show,...cols(info)}],day,day,"service",[{day,kind:"shows",cost:97841}]).days[0];
 assert.equal(summary({}).points,null);assert.equal(summary({}).residual,53265);
 const data=summary({A:978.41,B:532.65,C:0});
 assert.equal(data.gross,97841);assert.equal(data.points,53265);
 assert.equal(data.residual,0);assert.equal(data.amount,44576);
});
test("Ozon explicit poll deadlines and Yandex repair slots survive scheduler restore",async()=>{
 const s=await import("../infra/scheduler/status.mjs");
 const oz="/api/agents/ozon-finance-ads",ym="/api/agents/yandex-finance-campaigns-cron";
 const now=Date.parse(day+"T00:00:00Z");
 const at=ms=>new Date(now+ms).toISOString();
 assert.equal(s.advertisingBackgroundDeadline(oz,now,at(120000)),at(120000));
 assert.equal(s.advertisingBackgroundDeadline(oz,now,at(3600000)),at(3600000));
 const stage={state:"complete",warning:{report_day:day,reports:5}};
 s.restoreAdvertisingStage(ym,stage);
 assert.ok(s.advertisingBackgroundDue(ym,stage,now));
 assert.equal(s.advertisingBackgroundDue(ym,{...stage,warning:null},now),false);
});
