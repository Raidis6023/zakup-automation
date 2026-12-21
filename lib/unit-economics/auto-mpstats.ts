import {createHash} from "node:crypto";
import type {createAdminClient} from "@/lib/supabase/admin";
import {getWbSubjectMpstatsMacro,MpStatsError,type MpstatsSelection,type WbMpStatsMetrics} from "./mpstats-wb";
import {readSchemes,saveScheme,storedSource} from "./classify-existing";

type Db=ReturnType<typeof createAdminClient>;
type Page=NonNullable<Awaited<ReturnType<typeof readSchemes>>>;
type Product=Page["products"][number];
type Data=Record<string,unknown>;
type Subject={name:string;group:string};
type Scope={versionId:string;type:"whole"|"single"};
type Report={metrics?:WbMpStatsMetrics;warning?:string;stop?:boolean};
type Cached={expires:number;value:Promise<Report>};
const models=["wb-fbw","wb-fbs","ozon-fbo","ozon-fbs"] as const;

// Share an in-flight report even across the VED and analytics route bundles.
// This short-lived cache contains no product data or raw credentials.
const host=globalThis as typeof globalThis & {pandaAutoReports?:Map<string,Cached>};
const reports=host.pandaAutoReports??=new Map<string,Cached>();

async function loadReport(db:Db,token:string,subject:Subject):Promise<Report>{
 const {name,group}=subject;
 const {data:link,error}=await db.from("unit_wb_mpstats_mappings")
  .select("mpstats_scope,mpstats_path,mpstats_label").eq("wb_category",name).eq("wb_group",group).maybeSingle();
 if(error)throw error;
 const mapping:MpstatsSelection|undefined=link?{
  scope:link.mpstats_scope as MpstatsSelection["scope"],path:link.mpstats_path,label:link.mpstats_label
 }:undefined;
 const now=Date.now();
 for(const [key,item] of reports)if(item.expires<=now)reports.delete(key);
 const account=createHash("sha256").update(token).digest("hex");
 const key=JSON.stringify([account,name,group,mapping?.scope,mapping?.path,new Date(now).toISOString().slice(0,10)]);
 const cached=reports.get(account)??reports.get(key);
 if(cached)return cached.value;
 const entry:Cached={expires:now+15*60_000,value:getWbSubjectMpstatsMacro(name,token,group,mapping)
  .then(metrics=>{
   if(!metrics.buyoutRate||metrics.wbSppRate===null)entry.expires=Date.now()+60_000;
   return {metrics};
  }).catch((e:unknown)=>{
   entry.expires=Date.now()+60_000;
   const stop=e instanceof MpStatsError&&(e.kind==="rate-limited"||e.kind==="invalid");
   if(stop)reports.set(account,entry);
   return {stop,warning:e instanceof MpStatsError?e.message:"MPStats временно недоступен"};
  })};
 reports.set(key,entry);
 return entry.value;
}

function subjectOf(page:Page,id:string):Subject|null{
 const a=page.saved.get(id+":wb-fbw")?.data as Data|undefined;
 const b=page.saved.get(id+":wb-fbs")?.data as Data|undefined;
 if(!a||!b||typeof a.categoryId!=="string"||!a.categoryId||typeof a.categoryGroup!=="string"||
   !a.categoryGroup||a.categoryId!==b.categoryId||a.categoryGroup!==b.categoryGroup)return null;
 return {name:a.categoryId,group:a.categoryGroup};
}
function pending(page:Page,p:Product){
 return models.flatMap(model=>{
  const key=p.id+":"+model,prior=page.saved.get(key),calc=page.results.get(key);
  const data=prior?.data as Data|undefined;
  if(!prior||!data?.categoryId||!calc||calc.source_version_id!==p.source_version_id||calc.status!=="needs_input")return [];
  const wb=model.startsWith("wb");
  const buyout=calc.missing?.includes("Процент выкупа "+(wb?"WB":"OZON"));
  const spp=wb&&calc.missing?.includes("Процент СПП WB");
  if(!buyout&&!spp)return [];
  // A previous pass may have committed settings before its calculation was interrupted.
  const needBuyout=buyout&&data.buyoutRate==null;
  const needSpp=spp&&data.wbSppRate==null;
  const resume=(buyout&&Number(data.buyoutRate)>0)||(spp&&data.wbSppRate!=null);
  return needBuyout||needSpp||resume?[{model,prior,calc,data,needBuyout,needSpp,resume}]:[];
 });
}
function fillMissing(row:ReturnType<typeof pending>[number],m?:WbMpStatsMetrics):Data|null{
 const patch:Data={};
 if(row.needBuyout&&m?.buyoutRate&&m.buyoutRate>0&&m.buyoutRate<=1){
  Object.assign(patch,{buyoutRate:m.buyoutRate,buyoutSource:"wb-mpstats-subject-proxy",
   buyoutSourceSubject:m.subjectId,buyoutOrigin:m.buyoutOrigin,buyoutPeriod:m.range});
 }
 if(row.needSpp&&m&&m.wbSppRate!==null&&m.wbSppRate>=0&&m.wbSppRate<=1){
  Object.assign(patch,{wbSppRate:m.wbSppRate,wbSppSource:"mpstats-subject-fbo-fbs-average",
   wbSppOrigin:m.sppOrigin,wbSppPeriod:m.range,wbSppSampledProducts:m.sampledProducts});
 }
 return Object.keys(patch).length?{...row.data,...patch,mpstatsUpdatedAt:m?.sampledAt}:null;
}

// At most one different subject per request, independent of the number of SKUs.
// The next cursor precedes the first unprocessed product, including at page boundaries.
export async function fillMetricsPage(db:Db,after:string|null,getToken:()=>Promise<string|null>,scope?:Scope){
 const page=await readSchemes(db,after,scope);
 const summary={next:page?.next??null,updated:0,remaining:0,warning:""};
 if(!page)return summary;
 let subject:Subject|null=null,needsReport=false;
 const candidates:Product[]=[];
 for(const [i,p] of page.products.entries()){
  const current=subjectOf(page,p.id);
  if(!current)continue;
  const rows=pending(page,p);
  if(!rows.length)continue;
  if(subject&&(subject.name!==current.name||subject.group!==current.group)){
   summary.next=page.products[i-1].id;
   break;
  }
  subject=current;
  candidates.push(p);
  if(rows.some(r=>r.needBuyout||r.needSpp))needsReport=true;
 }
 if(!subject)return summary;
 let metrics:WbMpStatsMetrics|undefined;
 if(needsReport){
  const token=await getToken();
  if(!token)return {...summary,next:null,warning:"MPStats не подключён. Проверьте ключ в разделе «Администрирование → API»."};
  const report=await loadReport(db,token,subject);
  if(report.stop)return {...summary,next:null,warning:report.warning||"MPStats недоступен"};
  if(report.warning)summary.warning=report.warning;
  metrics=report.metrics;
 }
 // Re-read after the external call. A concurrent edit or new version must win.
 const fresh=needsReport?await readSchemes(db,after,scope):page;
 if(!fresh)return summary;
 const expected=subject;
 const update=async(original:Product)=>{
  const p=fresh.products.find(x=>x.id===original.id);
  if(!p||p.source_version_id!==original.source_version_id)return;
  const current=subjectOf(fresh,p.id);
  if(current?.name!==expected.name||current.group!==expected.group)return;
  const rows=pending(fresh,p);
  if(!rows.length)return;
  const source=storedSource(p);
  let updated=false,remaining=false;
  for(const row of rows){
   const next=fillMissing(row,metrics);
   if((row.needBuyout&&next?.buyoutRate==null)||(row.needSpp&&next?.wbSppRate==null))remaining=true;
   if(!next&&!row.resume)continue;
   const saved=await saveScheme(db,p,source,row.model,row.calc,row.prior,next??row.data,!next);
   if(saved)updated=true;
   else remaining=true;
  }
  if(updated)summary.updated++;
  if(remaining)summary.remaining++;
 };
 for(let i=0;i<candidates.length;i+=4){
  const results=await Promise.allSettled(candidates.slice(i,i+4).map(update));
  if(results.some(x=>x.status==="rejected"))summary.warning="Часть расчётов не сохранилась. Повторите проверку.";
 }
 if(summary.remaining&&!summary.warning)summary.warning="Не все показатели получены для «"+subject.name+"». Проверьте выкуп и СПП в карточке WB.";
 return summary;
}

export async function fillVersionMetrics(db:Db,scope:Scope,getToken:()=>Promise<string|null>){
 let after:string|null=null;
 do{
  const result=await fillMetricsPage(db,after,getToken,scope);
  after=result.next;
 }while(after);
}
