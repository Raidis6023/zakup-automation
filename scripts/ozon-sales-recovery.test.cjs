const test=require("node:test");
const assert=require("node:assert/strict");
const ts=require("typescript");
const src=require("node:fs").readFileSync("app/api/ozon/daily-sync/route.ts","utf8");
const start=src.indexOf("let previous:SalesWriteRow[]");
const end=src.indexOf("salesResult.postings=Array.from(unique.values());",start);
assert.ok(start>0&&end>start);
const code=src.slice(start,end)+"salesResult.postings=Array.from(unique.values());";
const run=new Function("supabaseRpc","getFboPostingsForRange","addDays","isoToMoscowDate",ts.transpile(`
 return (async()=>{
 let dailyStep="",salesDateFrom="2026-12-22",salesDateTo="2026-12-23";
 ${code}
 return {previous,requested,salesResult};
 })()`,{target:ts.ScriptTarget.ES2022}));
const a="2026-12-22",b="2026-12-23";
const x={posting_number:"A",created_at:a},y={posting_number:"B",created_at:b};
const fixture=async(get)=>run(async()=>[{sale_date:a}],async(from,to)=>({postings:get(from,to),requestsMade:1}),
 (day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10),v=>v);
test("healthy prefix requests yesterday only and counts exact duplicate once",async()=>{
 const result=await fixture((from,to)=>{assert.equal(from,b);assert.equal(to,b);return [y,y]});
 assert.deepEqual(result.requested,[b]);
 assert.deepEqual(result.salesResult.postings,[y]);
 assert.equal(result.previous.length,1);
});
test("inconsistent slices discard cached rows before window recovery",async()=>{
 const result=await fixture(from=>from===a?[x,y]:[x]);
 assert.deepEqual(result.requested,[a,b]);
 assert.deepEqual(result.previous,[]);
 assert.deepEqual(result.salesResult.postings,[x,y]);
});
test("conflicting copies are never written",async()=>{
 await assert.rejects(fixture(()=>[y,{...y,status:"cancelled"}]),/противоречивые/);
});
