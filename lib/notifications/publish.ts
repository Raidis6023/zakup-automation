import {createAdminClient} from "@/lib/supabase/admin";
import {scopeFor,markets,type Market} from "@/lib/workspace/policy";
import {events,type Kind} from "./model";
import {columns,type Db} from "./server";
import {eligible} from "./access";

export type Event={kind:Kind;market?:Market;title:string;body:string;token:string;href:string;rev?:string;critical?:boolean;action?:boolean};
export async function publish(db:Db,list:Event[]){
 if(!list.length)return;
 const {data}=await db.from("work_role_access").select(columns).eq("is_blocked",false).throwOnError();
 const batch=(data??[]).flatMap(user=>{
  const scope=scopeFor(user);
  return list.filter(e=>eligible(scope,e.kind,e.market)).map(e=>({
   uid:user.user_id,kind:e.kind,category:events[e.kind][0],severity:e.critical?"critical":"info",title:e.title,body:e.body,
   href:e.href,token:e.token,market:e.market??null,rev:e.rev||e.kind,action:!!e.action
  }));
 });
 for(let i=0;i<batch.length;i+=200)await db.rpc("panda_publish_notices",{batch:batch.slice(i,i+200)}).throwOnError();
}

type FinanceRow={article?:string;offer_id?:string;master_code?:string|null;data_gaps?:string[];dataGaps?:string[];missing_rates?:string[];result?:number|null;estimated_result?:number|null;preliminary_result?:number|null};
export function issues(rows:FinanceRow[]){
 const missing={enot:new Set<string>(),cost:new Set<string>(),mayak:new Set<string>(),profit:new Set<string>()};
 for(const r of rows){
  const name=r.article||r.offer_id;
  if(!name)continue;
  const gaps=(r.data_gaps||r.dataGaps||r.missing_rates||[]).join(" ");
  if(!r.master_code)missing.enot.add(name);
  if(/себестоим|цен[аы] закупа/i.test(gaps))missing.cost.add(name);
  if(/нет (?:полного расчёта )?ТК Маяк|^ТК Маяк|Себестоимость ТК Маяк/i.test(gaps))missing.mayak.add(name);
  if(r.result===null||r.estimated_result===null||r.preliminary_result===null)missing.profit.add(name);
 }
 return missing;
}
// Observe only a completed, unfiltered calculation. Never start a report or change its result.
export async function reportEvents(mp:Market,from:string,to:string,rows:FinanceRow[],duplicates=0){
 if(!rows.length)return;
 const db=createAdminClient(),missing=issues(rows);
 const prefix="finance:"+mp+":"+from+":"+to+":";
 const list:Event[]=[];
 const market=markets[mp],period=from+" — "+to;
 for(const k of Object.keys(missing) as (keyof typeof missing)[]){
  const articles=[...missing[k]].sort();
  if(articles.length)list.push({kind:k,market:mp,title:market+" · "+events[k][1],
   body:period+" · Артикулов: "+articles.length+" · "+articles.slice(0,5).join(", "),href:k==="profit"?"/manager":"/sku-list",token:prefix+k});
 }
 if(duplicates)list.push({kind:"duplicate",market:mp,title:market+" · Проверьте повторы операций",
  body:period+" · Совпадений идентификаторов: "+duplicates,token:prefix+"duplicate",href:"/wildberries/financier",critical:true});
 const {data}=await db.from("app_notifications").select("dedupe_key,kind").like("dedupe_key",prefix+"%").neq("kind","recalculated").limit(100).throwOnError();
 const resolved=new Set(data?.filter(n=>!list.some(e=>e.token===n.dedupe_key)).map(n=>n.dedupe_key));
 for(const token of resolved){
  const k=token.slice(prefix.length) as Kind;
  list.push({kind:k==="profit"?"recalculated":k,market:mp,title:market+" · После пересчёта",
   body:period+" · Устранено: "+events[k][1],token,rev:"resolved",href:k==="profit"?"/manager":"/sku-list"});
 }
 await publish(db,list);
}
