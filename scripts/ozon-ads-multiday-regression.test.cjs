const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const src=fs.readFileSync('lib/ozon/campaign-metrics.ts','utf8');
const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const m={exports:{}};
new Function('module','exports',js)(m,m.exports);
const parse=m.exports.parseCampaignCSV;
const historic=[
 'День;sku;Название товара;Расход, ₽, с НДС;Показы;Клики',
 '02.11.2026;1794475280;Товар 1;120,50;100;5',
 '03.11.2026;1794475280;Товар 1;75,35;80;4',
 '03.11.2026;1794475281;Товар 2;20,10;40;2'
].join('\n');
const data=parse(historic,'2026-11-02','2026-11-07');
assert.equal(data.length,3);
assert.equal(data.find(x=>x.day==='2026-11-02').expense,120.5);
assert.equal(data.filter(x=>x.day==='2026-11-03').length,2);
assert.throws(()=>parse(historic,'2026-11-04','2026-11-07'),/outside requested window/);
assert.throws(()=>parse('sku;Расход, ₽, с НДС\n1794475280;15,20','2026-11-02','2026-11-07'),/CSV_NO_DAILY_DATE/);
const w=fs.readFileSync('app/api/agents/ozon-finance-ads/worker.ts','utf8');
assert(w.includes('.order("date_from",{ascending:true})'));
assert(w.includes('Number(taskCheck.count)===0 || pendingMetrics.count===0'));
assert(w.includes('groupBy:"DATE"'));
assert(w.includes('splitTask(db,original)'));
console.log('PASS Ozon multi-day: 6-day DATE report attribution, out-of-range guard, daily fallback, redundant job skip');

const series={};
new Function('exports',ts.transpileModule(fs.readFileSync('app/components/finance/finance-series.ts','utf8'),
 {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(series);
const day='2026-12-10';
const known={estimated_result:100,allocated_seller_ppc:-7,revenue:150,cogs:30,mayak_expense:5};
const unknown={estimated_result:null,allocated_seller_ppc:-12.34,revenue:50};
const point=(rows,missing_days=[])=>series.dailyChanges([{day,report:{rows,missing_days,unallocated_amount:-10}}],'ozon')[0];
assert.equal(point([known,unknown]).v.profit,77.66);
assert.equal(point([known,unknown]).partialProfit,true);
assert.equal(point([unknown]).v.profit,null);
assert.equal(point([known,unknown],[day]).v.profit,null);
assert.equal(point([known]).v.profit,90);

const corrected='SKU;Расход, ₽;Корректировка бюджета;Списано бонусов;К оплате';
const single=text=>parse(text,'2026-12-03','2026-12-03');
const item=single(corrected+'\n123456;100;−5;10;85\nИтого;100;;;')[0];
assert.deepEqual([item.gross,item.adjustment,item.bonus,item.expense,item.balanced],[100,-5,-10,85,true]);
assert.equal(single(corrected+'\n123456;100;-5;10;')[0].expense,85);
assert.throws(()=>single(corrected+'\n123456;100;-5;10;\nИтого;125;;;'),/total mismatch/);
assert.throws(()=>single(corrected+'\n;100;-5;10;'),/Non-SKU/);
