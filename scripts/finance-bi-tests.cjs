const fs=require('node:fs'),assert=require('node:assert/strict'),ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
function moduleAt(path,react=React){const out=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020}}).outputText;const m={exports:{}};new Function('require','module','exports',out)(n=>n==='@/lib/number-display'?moduleAt('lib/number-display.ts'):n.endsWith('.css')?{}:n==='react'?react:n==='../../ui/sidebar-motion'?moduleAt("app/ui/sidebar-motion.ts"):n==='./chart-grid'?moduleAt('app/components/finance/chart-grid.ts'):require(n),m,m.exports);return m.exports;}
const chart=moduleAt('app/components/finance/BiChart.tsx'),series=moduleAt('app/components/finance/finance-series.ts');
const points=Array.from({length:31},(_,i)=>({day:'2026-10-'+String(i+1).padStart(2,'0'),values:{profit:i===5?null:i===10?-120:100+i*10}})),props={points,series:[{key:'profit',label:'Прибыль',color:'#5de0bd',negativeColor:'#ef4444'}],unit:'₽',label:'Прибыль'};
const html=renderToStaticMarkup(React.createElement(chart.default,props));assert.ok(html.includes('₽'));for(let i=1;i<=31;i+=3)assert.ok(html.includes(String(i).padStart(2,'0')+'.10'));assert.ok(html.includes('height="476"'));assert.ok(html.includes('#ef4444'));assert.ok(html.includes('negative-clip'));assert.ok(!html.includes('NaN'));assert.ok(chart.chartDomain([950,1000])[0]>900);
assert.equal(chart.chartNumber(null,'₽'),'Нет данных');
let active=null,hook=0;const fake={...React,useRef:()=>({current:null}),useEffect:()=>{},useId:()=>':test:',useState:v=>{const i=hook++;return [i===1?active:v,n=>{if(i===1)active=typeof n==='function'?n(active):n}];}};
const interactive=moduleAt('app/components/finance/BiChart.tsx',fake);function find(node,type){if(!node||typeof node!=='object')return null;if(node.type===type)return node;for(const c of React.Children.toArray(node.props?.children)){const v=find(c,type);if(v)return v}return null;}
const render=()=>{hook=0;return interactive.default(props)},svg=find(render(),'svg');svg.props.onPointerMove({clientX:500,currentTarget:{getBoundingClientRect:()=>({left:0})}});assert.ok(active!==null);const tip=renderToStaticMarkup(render());assert.ok(tip.includes('bi-tooltip'));assert.ok(tip.includes('Прибыль'));assert.ok(tip.includes('₽'));
const val={revenue:100,marketplace:50,inbound:20,advertising:10,profit:20,orders:1,buyouts:1};assert.equal(Object.values(series.percentageComposition(val)).reduce((a,b)=>a+b,0),100);const loss=series.percentageComposition({...val,profit:-20,marketplace:90});assert.equal(loss.profit,0);assert.ok(Math.abs(Object.values(loss).reduce((s,n)=>s+n,0)-100)<1e-8);const partial=series.percentageComposition({...val,inbound:null});assert.equal(partial.inbound,null);assert.equal(partial.marketplace,null);assert.ok(Math.abs(partial.profit+partial.advertising-100)<1e-8);
const daily=series.dailyChanges([{day:'2026-10-01',report:{rows:[{offer_id:'a',revenue:100,cogs:20,mayak_expense:5,estimated_result:30,advertising_amount:-10,order_count:2,buyout_units:1}],unallocated_amount:0,advertising:{finance_total:-10}}}], 'ozon');assert.equal(daily[0].v.revenue,100);assert.equal(daily[0].v.profit,30);
const missing=series.dailyChanges([{day:'2026-10-02',report:{rows:[],missing_days:['2026-10-02']}}],'ozon');assert.ok(Object.values(missing[0].v).every(v=>v===null));
const stacked=renderToStaticMarkup(React.createElement(chart.default,{points:[{day:'2026-10-01',values:series.percentageComposition(val)}],series:['profit','advertising','inbound','marketplace'].map(key=>({key,label:key,color:'#729bff'})),unit:'%',stacked:true,label:'Состав'}));assert.equal((stacked.match(/stroke-opacity="\.34"/g)||[]).length,4);assert.ok(stacked.includes('%'));assert.ok(!stacked.includes('₽'));
// Management reports retain every observed day without expanding the canvas.
const year = Array.from({length:366}, (_,i) => ({
  day: new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10),
  values: { profit: 1100 },
}));
const fitted = renderToStaticMarkup(React.createElement(chart.default, {...props, points:year, fit:true, lineOnly:true}));
assert.match(fitted, /<svg width="900" height="300"/);
assert.equal((fitted.match(/<circle /g) || []).length, year.length);
assert.match(fitted, />01\.01</);
assert.match(fitted, />31\.12</);
const ticks = [...fitted.matchAll(/class="bi-axis">([^<]+₽)<\/text>/g)].map(match=>match[1]);
assert.equal(new Set(ticks).size,5);
const renderProfit = values => renderToStaticMarkup(React.createElement(chart.default, {
  ...props, points:values.map((profit,i)=>({day:points[i].day,values:{profit}})),
}));
const symmetric = renderProfit([-100,null,100]);
assert.equal((symmetric.match(/data-zero=/g)||[]).length,1);
assert.equal((symmetric.match(/<line /g)||[]).length,5);
assert.match(symmetric,/>0\s₽<\/text>/);
assert.doesNotMatch(renderProfit([-100,null,0]),/data-zero=/);
assert.doesNotMatch(renderProfit([50,100]),/data-zero=/);
console.log('PASS: daily labels, fixed height, ruble axis, missing-day gaps, autoscale, point tooltip, percentage bars and losses');

