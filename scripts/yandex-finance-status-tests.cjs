const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
const source=fs.readFileSync('app/api/agents/yandex-finance-status/route.ts','utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
async function run({existing=null,listing=true,authorized=true,race=false,body={master_code:'000AAA',discontinued:true}}={}){
 const writes=[];
 const db={
  from(table){
   assert.equal(table,'yandex_products');
   const query={select(){return query},eq(){return query},limit(){return query},
    async maybeSingle(){return {data:listing?{id:1}:null,error:null}}};
   return query;
  },
  async rpc(name,args){
   assert.equal(name,'sku_list_set_discontinued');
   assert.equal(args.p_master,'000AAA');
   assert.equal(args.p_market,'yandex_market');
   if(race||existing?.status==='Сезонный')return {data:false,error:null};
   writes.push(args);
   return {data:true,error:null};
  }
 };
 const module={exports:{}};new Function('require','module','exports',js)(name=>name==='next/server'?{NextResponse:{json:(data,options)=>({data,status:options?.status??200})}}:{financeAccess:async()=>{if(!authorized)throw Error('Требуется авторизация');return db}},module,module.exports);
 const response=await module.exports.POST({json:async()=>body});return {response,writes};
}
(async()=>{
 let r=await run();assert.equal(r.response.status,200);assert.equal(r.writes[0].p_discontinued,true);
 r=await run({existing:{status:'Выводится из продажи'},body:{master_code:'000AAA',discontinued:false}});assert.equal(r.writes[0].p_discontinued,false);
 for(const options of [{authorized:false},{listing:false},{existing:{status:'Сезонный'}},{body:{master_code:'000AAA',discontinued:'true'}}]){r=await run(options);assert.notEqual(r.response.status,200);assert.equal(r.writes.length,0)}
 r=await run({race:true,existing:{status:'Активный'}});assert.equal(r.response.status,409);
 console.log('PASS: authenticated status edits, RPC parameters, rejected status updates, validation and conflict response');
})().catch(e=>{console.error(e);process.exitCode=1});
