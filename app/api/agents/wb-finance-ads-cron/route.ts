import {NextRequest,NextResponse} from 'next/server';
import {createAdminClient} from '../../../../lib/supabase/admin';
import {runAuxiliarySync} from '../wb-finance-aux-sync/route';
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=300;
async function executeSchedulerGet(request:NextRequest){
 const secret=process.env.CRON_SECRET;
 if(!secret||request.headers.get('authorization')!=='Bearer '+secret)
  return NextResponse.json({error:'Unauthorized'},{status:401});
 try{const result=await runAuxiliarySync('ads',Boolean(request.headers.get('X-Panda-Scheduler-Attempt')),request.headers.get('X-Panda-Scheduler-Engine')==='8'&&!!request.headers.get('X-Panda-Scheduler-Attempt'));
 const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 const to=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const from=new Date(Date.parse(to+'T00:00:00Z')-27*86400000).toISOString().slice(0,10);
 const {data,error}=await createAdminClient().from('wb_finance_ad_snapshots').select('snapshot_day').gte('snapshot_day',from).lte('snapshot_day',to);
 if(error)throw error;
 const covered=new Set((data??[]).map(x=>x.snapshot_day));
 return NextResponse.json({...result,coverage_complete:covered.size===28,recent_coverage_complete:covered.has(to),history_missing_days:28-covered.size},{status:result.ok?200:503});}
 catch(e){return NextResponse.json({error:e instanceof Error?e.message:'WB ads sync failed'},{status:503});}
}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/wb-finance-ads-cron" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/wb-finance-ads-cron",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
