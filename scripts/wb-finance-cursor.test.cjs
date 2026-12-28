const assert=require("node:assert/strict");
const test=require("node:test");
const {exactFinanceId,parseFinanceJson,financeBody,normalizeFinanceReports,missingReportDays,validateFinancePage,verifyFinanceTotals,auditFinanceIdentities}=require("../lib/wb/finance-cursor.mjs");
const from="2026-12-06",to=from,reportId="900719925474099312";
const report=normalizeFinanceReports([{reportId,dateFrom:from,dateTo:to,currency:"RUB",reportType:1,forPaySum:"80.30",deliveryServiceSum:"4.20"}],from,to)[0];
const initial={cursor:"0",reports:[report],seen:{},sums:{},days:{}};
const row=(rrdId,overrides={})=>({rrdId,reportId,currency:"RUB",rrDate:from,docTypeName:"Продажа",forPay:"100.30",deliveryService:"2.10",...overrides});
test("WB finance preserves int64 and sends numeric rrdId with Moscow dates",()=>{
 const raw=parseFinanceJson('{"reportId":900719925474099312,"rrdId":900719925474099311}');assert.equal(raw.reportId,reportId);assert.equal(raw.rrdId,"900719925474099311");assert.match(financeBody(from,to,"daily",raw.rrdId),/"rrdId":900719925474099311}/);assert.equal(JSON.parse(financeBody(from,to,"daily","0")).period,"daily");assert.throws(()=>exactFinanceId(9007199254740992));
});
test("WB finance cumulative cursor, signed totals, and duplicate protection",()=>{
 const first=validateFinancePage([row("10")],initial,from,to);const second=validateFinancePage([row("20",{docTypeName:"Возврат",forPay:"20"})],first,from,to);assert.equal(second.cursor,"20");assert.equal(second.days[from],2);assert.deepEqual(verifyFinanceTotals(second,from,to),{absent:[],differences:[],uncompared:[]});assert.throws(()=>validateFinancePage([row("10")],first,from,to),/DUPLICATE/);assert.throws(()=>validateFinancePage([row("20"),row("20")],first,from,to),/DUPLICATE/);assert.throws(()=>validateFinancePage([row("30",{currency:"KZT"})],second,from,to),/SCOPE/);assert.equal(verifyFinanceTotals(first,from,to).differences.length,2);assert.equal(verifyFinanceTotals(initial,from,to).absent.length,1);assert.deepEqual(missingReportDays("2026-12-05",to,[report]),["2026-12-05"]);assert.deepEqual(auditFinanceIdentities([row("10"),row("10"),{}]),{rows:3,duplicates:1,unidentified:1});
});
const {wbLogisticsRub}=require("../lib/wb/logistics.mjs");
test("WB logistics uses signed service costs, never shipment counts",()=>{
 const lines=[
  {deliveryAmount:1,deliveryService:"174.52"},
  {returnAmount:1,deliveryService:50},
  {deliveryAmount:0,deliveryService:-24.52},
  {deliveryAmount:5,deliveryService:0},
  {deliveryAmount:3},
 ];
 assert.deepEqual(lines.map(wbLogisticsRub),[174.52,50,-24.52,0,0]);
 assert.equal(Math.round(lines.reduce((net,line)=>net-wbLogisticsRub(line),300)*100),10000);
});
