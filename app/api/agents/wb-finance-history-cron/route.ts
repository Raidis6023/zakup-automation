import { finance,scopeFor } from "@/lib/workspace/policy";
import {NextRequest,NextResponse} from 'next/server';
import {createClient} from '../../../../lib/supabase/server';
import {createAdminClient} from '../../../../lib/supabase/admin';
import {GET as runFinanceCron} from '../wb-finance-cron/route';
function invokeHistory(req:NextRequest,secret:string){const url=new URL(req.url);url.pathname='/api/agents/wb-finance-cron';url.searchParams.set('history','1');return runFinanceCron(new NextRequest(url,{headers:{authorization:'Bearer '+secret}}));}
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=300;
async function executeSchedulerGet(req:NextRequest){
 const key=process.env.CRON_SECRET;
 if(!key||req.headers.get('authorization')!=='Bearer '+key)return NextResponse.json({error:'Unauthorized'},{status:401});
 return invokeHistory(req,key);
}
export async function POST(req:NextRequest){
 try{
  const session=await createClient(),{data:{user}}=await session.auth.getUser();
  if(!user)throw Error('Требуется авторизация');
  const db=createAdminClient(),{data,error}=await db.from('work_role_access').select('system_role,category_marketplace,admin_level,is_blocked,permissions').eq('user_id',user.id).maybeSingle();
  if(error||!data||data.is_blocked||!finance(scopeFor(data), "wb", true))throw Error('Недостаточно прав');
  const secret=process.env.CRON_SECRET;if(!secret)throw Error('Не настроен CRON_SECRET');return invokeHistory(req,secret);
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Ошибка'},{status:403});}
}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/wb-finance-history-cron" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/wb-finance-history-cron",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
