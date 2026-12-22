import { readHttpReport } from "@/lib/api-usage/http";
import { usageDirectory } from "@/lib/usage/directory";
import { NextResponse } from "next/server";
import { availability,catalog,markets,roles,sources } from "@/lib/usage/catalog";
import { limitedJson } from "@/lib/usage/protocol";
import { dayAt,range,report,shift,type Snapshot } from "@/lib/usage/report";
import { localJournal } from "@/lib/usage/journal";
import { parseReset } from "@/lib/usage/reset";
import { audience,production,sessionAccess,version } from "@/lib/usage/server";

export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
const denied=()=>json({error:"Раздел доступен только администратору."},403);
const unavailable=()=>json({error:"Нет связи с хранилищем статистики. Проверьте доступ к хранилищу на сервере."},503);

// Never split an existing pilot between two stores. An installation with no
// previous collection can use the web service's dedicated persistent volume.
async function backend(session:NonNullable<Awaited<ReturnType<typeof sessionAccess>>>,from:string,to:string){
  if(localJournal&&await localJournal.status()!==null)return {local:localJournal};
  const result=await session.db.rpc("panda_usage_read",{p_admin:session.user,p_from:from,p_to:to});
  if(result.error?.code==="PGRST202"||result.error?.code==="42883")return {local:localJournal};
  if(result.error||!result.data)throw Error("Unavailable");
  const snapshot=result.data as Snapshot;
  if(!snapshot.start&&localJournal)return {local:localJournal};
  return {snapshot};
}

export async function GET(request:Request) {
  try {
    const session=await sessionAccess();
    if(!session?.admin)return denied();
    const q=new URL(request.url).searchParams;
    if (q.get("view") === "http") {
      const days = Number(q.get("days") ?? 7);
      if (![1, 7, 30, 90].includes(days)) return json({error:"Проверьте период."}, 400);
      return json(await readHttpReport(production ? usageDirectory() : null, days));
    }
    const end=q.get("to")||dayAt(Date.now());
    const p=range(q.get("from")||shift(dayAt(Date.now()),-29),end);
    const f={role:q.get("role")||"",mode:q.get("mode")||"",entry:q.get("entry")||"",
      state:q.get("state")||"",market:q.get("market")||"",section:q.get("section")||""};
    if(!p|| (f.role&&!Object.hasOwn(roles,f.role)) || (f.mode&&!["work","admin"].includes(f.mode)) ||
       (f.entry&&!Object.hasOwn(sources,f.entry)) || (f.market&&!Object.hasOwn(markets,f.market)) ||
       (f.state&&!Object.hasOwn(availability,f.state)) || (f.section&&!catalog.some(t=>t.section===f.section))) {
       return json({error:"Проверьте фильтры и период. Доступно до 180 дней за последние 13 месяцев."},400);
    }
    const {local,snapshot}=await backend(session,p.fetchFrom,p.to);
    const today=dayAt();
    if(local){
      const users=production&&await local.status()?await audience(session.db):[];
      const data=await local.snapshot(p.fetchFrom,p.to,users);
      return json({...report({...data,enabled:data.enabled&&production},p,f),production,today,local:true});
    }
    if(!snapshot){
      const empty:Snapshot={enabled:false,verified:false,start:null,last:null,checked:null,access:[],events:[],jobs:[],gaps:[]};
      return json({...report(empty,p,f),production:false,missingSchema:true,today});
    }
    return json({...report({...snapshot,enabled:snapshot.enabled&&production},p,f),production,today});
  } catch {return unavailable();}
}

export async function POST(request:Request) {
  try {
    const body=await limitedJson(request,256).catch(()=>null);
    if(!body||!["start","stop","verify","reset"].includes(body.command)||body.confirmed!==true)return json({error:"Требуется подтверждение."},400);
    const session=await sessionAccess();
    if(!session?.admin||!production)return denied();
    if(body.command==="reset"){
      const r=parseReset(body);
      if(!r)return json({error:"Проверьте период и область сброса."},400);
      if(!localJournal||await localJournal.status()===null)return json({error:"Нет локального журнала для сброса."},409);
      return json({ok:true,removed:await localJournal.reset(r)});
    }
    const {local,snapshot}=await backend(session,dayAt(),dayAt());
    if(local){
      const ok=await local.control(body.command,body.command==="start"?await audience(session.db):[]);
      return ok?json({ok:true}):json({error:"Не удалось выполнить команду. Проверьте поступление событий."},409);
    }
    if(!snapshot)return unavailable();
    const result=await session.db.rpc("panda_usage_control",{
      p_admin:session.user,p_command:body.command,p_catalog:catalog,p_version:version
    });
    if(result.error)return json({error:"Проверка не завершена. Убедитесь, что получены события и все источники доступны."},409);
    return json({ok:true});
  } catch {return unavailable();}
}
