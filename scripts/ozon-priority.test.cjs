const assert=require("node:assert/strict"),fs=require("fs"),ts=require("typescript");
const m={exports:{}};
new Function("exports",ts.transpileModule(fs.readFileSync("lib/ozon/queue-priority.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(m.exports);
const {nextBatch}=m.exports;
const days=[24,23,...Array.from({length:14},(_,i)=>21-i)].map(id=>({id,date_from:"2026-12-"+String(id).padStart(2,"0"),date_to:"2026-12-"+String(id).padStart(2,"0")}));
const tasks=days.flatMap(j=>Array.from({length:12},(_,i)=>({job_id:j.id,day:j.date_from,date_to:j.date_to,campaign_id:i===11?"41047414":String(10000+i)})));
const charges=tasks.map(t=>({day:t.day,campaign:t.campaign_id,valid:true,items:[],type_id:"41",cents:t.job_id===23?-1:t.campaign_id==="41047414"?-10000:-100}));
const yesterday=days[0].date_to;
assert.equal(nextBatch(days,tasks,charges,yesterday).job,24);
const history=nextBatch(days,tasks,charges,yesterday,yesterday);
assert.equal(history.job,8);
assert.equal(history.ids.length,10);
assert.equal(history.ids[0],"41047414");
assert.equal(nextBatch(days.slice(1),tasks,charges,yesterday).job,8);
assert.equal(nextBatch(days.slice(1),tasks,[],yesterday),null);
for(let i=0;i<28;i++){
 const b=nextBatch(days.slice(2),tasks,charges,yesterday);
 const rows=tasks.filter(t=>t.job_id===b.job&&b.ids.includes(t.campaign_id));
 assert.equal(new Set(rows.map(r=>r.day)).size,1);
 rows.forEach(t=>tasks.splice(tasks.indexOf(t),1));
}
assert.equal(nextBatch(days.slice(2),tasks,charges,yesterday),null);
console.log("PASS 14 days, alternating lanes, amount priority, date isolation");
