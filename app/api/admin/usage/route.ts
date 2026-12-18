import { NextResponse } from "next/server";
import { availability,catalog,markets,roles,sources } from "@/lib/usage/catalog";
import { limitedJson } from "@/lib/usage/protocol";
import { dayAt,range,report,shift,type Snapshot } from "@/lib/usage/report";
import { production,sessionAccess,version } from "@/lib/usage/server";

export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
const denied=()=>json({error:"Раздел доступен только администратору."},403);
const unavailable=()=>json({error:"Нет связи с хранилищем статистики. Проверьте установку миграции и доступ к базе."},503);

export async function GET(request:Request) {
  try {
    const session=await sessionAccess();
    if(!session?.admin)return denied();
    const q=new URL(request.url).searchParams;
    const end=q.get("to")||dayAt(Date.now());
    const p=range(q.get("from")||shift(dayAt(Date.now()),-29),end);
    const f={role:q.get("role")||"",mode:q.get("mode")||"",entry:q.get("entry")||"",
      state:q.get("state")||"",market:q.get("market")||"",section:q.get("section")||""};
    if(!p|| (f.role&&!Object.hasOwn(roles,f.role)) || (f.mode&&!["work","admin"].includes(f.mode)) ||
       (f.entry&&!Object.hasOwn(sources,f.entry)) || (f.market&&!Object.hasOwn(markets,f.market)) ||
       (f.state&&!Object.hasOwn(availability,f.state)) || (f.section&&!catalog.some(t=>t.section===f.section))) {
       return json({error:"Проверьте фильтры и период. Доступно до 180 дней за последние 13 месяцев."},400);
    }
    const result=await session.db.rpc("panda_usage_read",{p_admin:session.user,p_from:p.fetchFrom,p_to:p.to});
    if(result.error?.code==="PGRST202"||result.error?.code==="42883") {
      const empty:Snapshot={enabled:false,verified:false,start:null,last:null,checked:null,access:[],events:[],jobs:[],gaps:[]};
      return json({...report(empty,p,f),production:false,missingSchema:true,today:dayAt(Date.now())});
    }
    if(result.error||!result.data)return unavailable();
    const snapshot=result.data as Snapshot;
    return json({...report({...snapshot,enabled:snapshot.enabled&&production},p,f),production,today:dayAt(Date.now())});
  } catch {return unavailable();}
}

export async function POST(request:Request) {
  try {
    const body=await limitedJson(request,256).catch(()=>null);
    if(!body||!["start","stop","verify"].includes(body.command)||body.confirmed!==true)return json({error:"Требуется подтверждение."},400);
    const session=await sessionAccess();
    if(!session?.admin||!production)return denied();
    const result=await session.db.rpc("panda_usage_control",{
      p_admin:session.user,p_command:body.command,p_catalog:catalog,p_version:version
    });
    if(result.error)return json({error:"Проверка не завершена. Убедитесь, что получены события и все источники доступны."},409);
    return json({ok:true});
  } catch {return unavailable();}
}
