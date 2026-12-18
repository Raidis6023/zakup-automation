import { NextResponse } from "next/server";
import { limitedJson,parseBatch } from "@/lib/usage/protocol";
import { production,sessionAccess,version } from "@/lib/usage/server";

export const dynamic="force-dynamic";
const reply=(status:number,enabled=false)=>NextResponse.json({enabled},{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(){
  if(!production)return reply(200);
  try{
    const session=await sessionAccess();
    if(!session)return reply(401);
    const result=await session.db.rpc("panda_usage_status");
    return reply(200,!result.error&&result.data===true);
  }catch{return reply(503);}
}
export async function POST(request:Request){
  if(!production)return reply(410);
  try{
    const body=await limitedJson(request).catch(()=>null);
    if(!body)return reply(400);
    const session=await sessionAccess();
    if(!session)return reply(401);
    const rows=parseBatch(body,session.admin);
    if(!rows)return reply(400);
    const result=await session.db.rpc("panda_usage_write",{p_user:session.user,p_events:rows,p_version:version});
    if(result.error)return reply(503);
    return result.data?reply(200,true):reply(410);
  }catch{return reply(503);}
}
