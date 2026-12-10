const fs=require('node:fs'),assert=require('node:assert/strict'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const source=p=>fs.readFileSync(p,'utf8');
const transpiled=ts.transpileModule(source('app/components/finance/BiChart.tsx'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const moduleRef={exports:{}};
const motionRef={exports:{}};
const motionJs=ts.transpileModule(source('app/ui/sidebar-motion.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('module','exports',motionJs)(motionRef,motionRef.exports);
new Function('require','module','exports',transpiled)(id=>id.endsWith('.css')?{}:id==='../../ui/sidebar-motion'?motionRef.exports:require(id),moduleRef,moduleRef.exports);
const html=renderToStaticMarkup(React.createElement(moduleRef.exports.default,{
 points:[{day:'2026-11-03',values:{drr:null}},{day:'2026-11-04',values:{drr:16.55}},{day:'2026-11-05',values:{drr:null}}],
 series:[{key:'drr',label:'ДРР',color:'#A99BFF'}],unit:'%',label:'ДРР'
}));
assert(html.includes('r="3"'),'an isolated day with known DRR must be visible');
assert(!html.includes('NaN'));
const css=source('app/ozon/financier/financier.css');
assert(css.includes('.ozf-page table.ozf-financial-table thead tr > th'));
assert(css.includes('justify-content: center !important;'));
for(const path of ['app/ozon/financier/page.tsx','app/wildberries/financier/page.tsx','app/yandex-market/financier/page.tsx']){
 assert(source(path).includes('financier.css'),'shared header stylesheet absent in '+path);
}
const ym=source('app/yandex-market/financier/YandexFinanceTable.tsx');
assert(ym.includes('profit:d.result===null?(d.composition===null?null:d.composition.profit/100):d.result/100'));
assert(ym.includes('Операций» показывает количество событий'));
assert(ym.includes('r.details.filter(d=>d.amount===null||d.amount!==0||(d.count??0)>0)'));
const trend=source('app/ozon/financier/CampaignCharts.tsx');
assert(trend.includes("metric.key==='drr'&&points.some(p=>p.available&&p.drr===null)"));
console.log('PASS shared 3-market header centering, isolated campaign point, Yandex provisional graph and zero-charge explanations');

(async()=>{
 const {chooseAdvertisingWindow,RECENT_KEY,HISTORY_KEY,batchSize,missingCampaigns,readAdvertisingCharges,activityEvidence,classifyMissingStats,advertisingReconciliation}=await import('../lib/wb/advertising-recovery.mjs');
 const from='2026-10-30',to='2026-11-26',history={stage:'partial',from:'2026-10-01',to:'2026-10-28'};
 assert.equal(chooseAdvertisingWindow(from,to,new Set(),null,history).key,RECENT_KEY);
 const covered=new Set(Array.from({length:28},(_,i)=>new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10)));
 assert.deepEqual(chooseAdvertisingWindow(from,to,covered,null,history),{key:HISTORY_KEY,from:history.from,to:history.to});
 const {chooseSchedulerAdvertisingWindow:pickWindow,advertisingWindowKey:spanKey,advertisingRouteRetryAt,schedulerSeedRetryAt}=await import('../lib/wb/advertising-recovery.mjs');
 const today='2026-12-03',recentStart='2026-11-06',now=Date.parse('2026-12-04T03:37:00Z');
 const pastDays=new Set(Array.from({length:29},(_,i)=>new Date(Date.parse('2026-10-01')+i*86400000).toISOString().slice(0,10)));
 const legacy={key:RECENT_KEY,stage:'partial',from,to,updatedAt:'2026-12-04T03:25:00Z'};
 const newSpan={key:spanKey('2026-11-27',today),from:'2026-11-27',to:today};
 const oldSpan={key:spanKey(from,to),from,to};
 assert.deepEqual(pickWindow(recentStart,today,pastDays,[legacy],now),newSpan,'immediately start the fresh uncovered tail without overwriting legacy progress');
 assert.deepEqual(chooseAdvertisingWindow(recentStart,today,pastDays,legacy,null),{key:RECENT_KEY,from,to},'manual action keeps its original cursor and period');
 const freshPartial={...newSpan,stage:'partial',updatedAt:'2026-12-04T03:36:00Z'};
 assert.deepEqual(pickWindow(recentStart,today,pastDays,[legacy,freshPartial],now),{...oldSpan,seedKey:RECENT_KEY},'resume oldest runnable span from its read-only legacy seed');
 const oldCopy={...oldSpan,stage:'partial',updatedAt:'2026-12-04T03:36:30Z'};
 assert.deepEqual(pickWindow(recentStart,today,pastDays,[legacy,oldCopy,freshPartial],now),newSpan,'rotate runnable checkpoints without reseeding after a restart');
 const hourLater='2026-12-04T04:37:00.000Z';
 const previous={ids:Array.from({length:580},(_,i)=>i+1),next:580,deferred:Array.from({length:433},(_,i)=>i+1),
  empty_status:200,empty_campaign_ids:Array.from({length:10},(_,i)=>i+1),retryAt:hourLater};
 assert.equal(schedulerSeedRetryAt(previous,now),undefined,'one empty 10-ID batch cannot freeze the other 423 deferred IDs of a legacy cursor');
 assert.equal(schedulerSeedRetryAt({...previous,limit_status:429},now),hourLater);
 assert.equal(schedulerSeedRetryAt({...previous,empty_campaign_ids:null},now),hourLater);
 const completed=new Set([...pastDays,...covered]);
 assert.deepEqual(pickWindow(recentStart,today,completed,[legacy,freshPartial],now),newSpan,'an old manual seed cannot restart an already published scheduler range');
 const waiting={diagnostic_code:'WB_EMPTY_RESPONSE',retryAt:hourLater};
 assert.equal(advertisingRouteRetryAt(newSpan,waiting,recentStart,today,pastDays,[legacy,freshPartial],now),'2026-12-04T03:52:00.000Z');
 assert.equal(advertisingRouteRetryAt(newSpan,{...waiting,diagnostic_code:'RATE_LIMIT',provider_http_status:429},recentStart,today,pastDays,[legacy,freshPartial],now),hourLater);
 assert.equal(advertisingRouteRetryAt(newSpan,waiting,recentStart,today,pastDays,[{...legacy,retryAt:'2026-12-04T04:18:00Z'},freshPartial],now),'2026-12-04T04:18:00.000Z');
 assert.deepEqual(pickWindow('2026-11-07','2026-12-04',pastDays,[legacy,oldCopy,freshPartial],now),{key:spanKey('2026-12-04','2026-12-04'),from:'2026-12-04',to:'2026-12-04'},'next cycle preserves the partial span and reserves only its missing tail');
 const overlapHistory={...legacy,key:HISTORY_KEY,from:'2026-11-25',to:'2026-12-01'};
 assert.deepEqual(pickWindow(recentStart,today,pastDays,[overlapHistory,oldCopy,freshPartial],now),newSpan,'an overlapping legacy history cursor cannot replace active scheduler checkpoints');
 assert.equal(batchSize([1,2],{1:1},true),10);
 assert.equal(batchSize([1,2],{1:2},true),1);
 assert.deepEqual(missingCampaigns([1,2,3,4],[{advertId:1,days:[]},{advertId:2},{advertId:4,sum:20,days:[]}]),[2,3,4]);
 assert.equal(batchSize([1,2],{2:3},true),1);
 const ledger=readAdvertisingCharges([{advertId:3,updNum:1,updTime:'2026-11-20T10:00:00+03:00',updSum:10}],from,to);
 assert.equal(ledger.total,10);
 assert.equal(readAdvertisingCharges([{advertId:3,updSum:null}],from,to),null);
 assert.deepEqual(activityEvidence([1,2,3],[{advertId:1,timestamps:{created:'2026-11-29T00:00:00+03:00'}},{advertId:2,status:7,timestamps:{created:'2025-01-01',ended:'2026-10-25'}},{advertId:3,timestamps:{created:'2026-11-29'}}],ledger,from,to),{outside:[1],billed:[3],unknown:[2]});
 assert.deepEqual(activityEvidence([2],[{advertId:2,status:7,timestamps:{created:'2025-01-01',ended:'2025-02-01'}}],ledger,from,to).outside,[2]);
 assert.deepEqual(activityEvidence([2],[{advertId:2,status:11,timestamps:{created:'2025-01-01',ended:'2025-02-01'}}],ledger,from,to).outside,[]);
 assert.equal(classifyMissingStats([1,2],[{advertId:1}],false).reason,'INCOMPLETE_STRUCTURE');
 assert.equal(classifyMissingStats([1,2],[],false).reason,'CAMPAIGN_OMITTED');
 assert.equal(classifyMissingStats([1,2],[],true).reason,'EMPTY_BODY');
 assert.equal(advertisingReconciliation(ledger,{2:0,3:8},[1,2,3],[1]).difference,2);
 assert.equal(advertisingReconciliation(ledger,{3:8},[1,2,3],[1]).difference,null);
 assert.equal(advertisingReconciliation(ledger,{},[1,2],[]).charged_unmapped,1);
 const path=require('node:path');
 const XLSX=require('xlsx');
 function loadTs(file){
  const out=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const mod={exports:{}};new Function('require','exports','module',out)(name=>name.startsWith('.')?loadTs(path.resolve(path.dirname(file),name+'.ts')):require(name),mod.exports,mod);return mod.exports;
 }
 const parser=loadTs(path.resolve('lib/yandex/campaign-metrics.ts'));
 assert.deepEqual(parser.parseShowsJson([{offerId:'A',cost:5,shows:10,clicks:2,cartAddition:0,orderedCount:0,orderedAmount:0}])[0],{offer_id:'A',expense:5,views:10,clicks:2,carts:0,orders:0,revenue:0});
 assert.throws(()=>parser.parseShowsJson([{offerId:'A',cost:'oops',shows:1,clicks:1}]),e=>e.code==='INVALID_NUMBER'&&e.field==='expense'&&e.row===1);
 const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Ваш SKU','Показы товаров с бустом продаж с оплатой за показы','Клики по товарам с бустом продаж с оплатой за показы','Расчётные расходы на буст продаж с оплатой за показы, ₽'],['A',12,3,7]]),'offers');
 assert.equal(parser.parsePromotionFile(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}),'shows')[0].expense,7);
 const partialBook=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(partialBook,XLSX.utils.aoa_to_sheet([['Ваш SKU','Показы товаров с бустом продаж с оплатой за показы','Клики по товарам с бустом продаж с оплатой за показы','Расчётные расходы на буст продаж с оплатой за показы, ₽'],['A',12,3,7],['B',3,2,null],['B',2,1,1],['C',0,0,0]]),'offers');
 const partial=parser.parsePromotionPartial(XLSX.write(partialBook,{type:'buffer',bookType:'xlsx'}),'shows');
 assert.deepEqual(partial.rows.map(x=>x.offer_id),['A','C']);
 assert.equal(partial.issues[0].row,3);assert.equal(partial.issues[0].code,'MISSING_EXPENSE');assert.equal(partial.missingOffers,1);
 assert.deepEqual(parser.compareCampaignCosts([{cost:5,realCost:4}]),{estimated:5,actual:4,difference:-1,rows:1});
 assert.equal(parser.compareCampaignCosts([{cost:5,realCost:null}]),null);
 assert.deepEqual(parser.bookedPromotionCost([{source:'expense',sheet:'Буст продаж, оплата за показы',serviceDate:'2026-11-14',amount:12345}],'2026-11-14','shows'),{amount:123.45,rows:1});
 assert.equal(parser.bookedPromotionCost([],'2026-11-14','shows'),null);
 const content=Buffer.from(JSON.stringify([{offerId:'A',cost:5,shows:10,clicks:2}]));
 const name=Buffer.from('business_shows_boost_consolidated_offers.json');
 const compressed=require('node:zlib').deflateRawSync(content);
 let crc=0xffffffff;for(const byte of content){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(content.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(content.length,24);central.writeUInt16LE(name.length,28);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+compressed.length,16);
 const zip=Buffer.concat([local,name,compressed,central,name,end]);
 assert.equal(parser.parsePromotionFile(zip,'shows')[0].expense,5);
 const corrupted=Buffer.from(zip);corrupted.writeUInt32LE((crc^1)>>>0,local.length+name.length+compressed.length+16);
 assert.throws(()=>parser.parsePromotionFile(corrupted,'shows'),e=>e.code==='INVALID_ARCHIVE'&&e.format==='JSON');
 console.log('PASS: independent WB cursors, reduced retry batches, missing campaign evidence, Yandex JSON ZIP integrity and XLSX parser');
})().catch(error=>{console.error(error);process.exitCode=1;});

const wbFinanceSource=source('app/api/agents/wb-finance/route.ts');
require('./wb-scheduler-ad-entrypoints.test.cjs');
require('./wb-advertising-retry.test.mjs');
require('./yandex-promotion-warning.test.cjs');
require('./yandex-scheduler-warning-route.test.cjs');
require('./yandex-warning-display.test.cjs');
assert.match(wbFinanceSource,/\.in\('sync_key',\['wb_ad_fullstats_progress','wb_ad_fullstats_recent_progress'\]\)/);
assert.match(wbFinanceSource,/selectedAdJob\?\.stage/);

require("./wb-finance-cursor.test.cjs");
