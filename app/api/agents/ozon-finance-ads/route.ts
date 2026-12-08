import {getIntegrationStatuses} from "@/lib/integrations/secrets";
import {seedOzonAdvertising} from "@/lib/server/ozon-advertising-plan";
import {exclusiveOperation,busyResponse} from "@/lib/server/operation-guard";
import {observeRoute} from "@/lib/server/system-diagnostics";
import {NextRequest,NextResponse} from 'next/server';
import {runHistoricalAdvertising} from './worker';
import {runDailySkuAdvertising} from '../ozon-finance-ads-daily/worker';
import {financeAccess} from '../../../../lib/yandex/finance-access';
import {createAdminClient} from '../../../../lib/supabase/admin';
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=300;
const valid=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
async function executeAdvance(request:NextRequest,manual=false){
 const started=Date.now(),scheduled=!!request.headers.get("X-Panda-Scheduler-Attempt")&&!manual;
 let dailyRan=false,dailyRetryAt=0;
 // Current CPC SKU endpoint only supports today and yesterday.
 // Historical campaign reports are handled separately below.
 // Do not spend every backlog tick redownloading yesterday's already
 // completed CPC report: the previous design blocked historical recovery.
 const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 let daily:Awaited<ReturnType<typeof runDailySkuAdvertising>>|{ok:boolean;day:string;rows_saved:number;state:string}|null=null;
 if(!manual){
  const db=createAdminClient();
  const {data:state,error}=await db.from('ozon_finance_ad_sku_sync_status')
   .select('status,rows_saved,checked_at').eq('account_key','main')
   .eq('source','cpc_sku_current').eq('day',yesterday).maybeSingle();
  if(error)throw error;
  const checked=state?.checked_at?Date.parse(state.checked_at):0;
  if(state&&['complete','empty'].includes(state.status))
   daily={ok:true,day:yesterday,rows_saved:state.rows_saved??0,state:'cached'};
  else if(state?.status==='failed'&&Date.now()-checked<2*3600000&&(Date.parse((await getIntegrationStatuses()).ozonPerformance.updatedAt??'')||0)<=checked)
   {daily={ok:false,day:yesterday,rows_saved:state.rows_saved??0,state:'retry_cooldown'};dailyRetryAt=checked+2*3600000;}
  else {dailyRan=true;daily=await runDailySkuAdvertising();}
 }
 if(scheduled&&!dailyRan){
  try{await seedOzonAdvertising(today);}
  catch{return NextResponse.json({ok:false,scheduler_v2:true,daily_sku:daily,coverage_complete:false,diagnostic_code:"DATABASE",diagnostic_step:"advertising_plan",provider_http_status:null},{status:503});}
 }
 let processed=0,last:Record<string,unknown>=scheduled&&dailyRan?{ok:true,phase:'daily_sku_step',retry_scope:'history'}:{phase:'idle'},status=200;
 for(let i=0;i<18&&Date.now()-started<240000&&!(scheduled&&dailyRan);i++){
  const response=await runHistoricalAdvertising(request),result=await response.json() as Record<string,unknown>;
  last=result;status=response.status;
  if(result.phase==='report_saved')processed+=Number(result.batch_size??1);
  if(!response.ok||['idle','lease_or_cooldown','report_processing','sync_error','ozon_global_quota','cooldown','history_cooldown','report_terminal_error'].includes(String(result.phase)))break;
  // The protected database scheduler runs frequently. Never park a
  // Vercel function for 125s waiting for Ozon to generate a CSV. Poll the
  // UUID on the next scheduled invocation after provider cooldown instead.
  if(result.phase==='report_requested')break;
 }
 let coverageComplete=false,historyMissing=28,yesterdayHistory=false,missingDates:string[]=[];
 if(!manual){
  const from=new Date(Date.parse(yesterday+'T00:00:00Z')-27*86400000).toISOString().slice(0,10);
  const {data,error}=await createAdminClient().from('ozon_finance_ad_coverage').select('day').eq('account_key','main').gte('day',from).lte('day',yesterday);
  if(error)throw error;
  const days=new Set((data??[]).map(x=>x.day));
  missingDates=Array.from({length:28},(_,i)=>new Date(Date.parse(from+'T00:00:00Z')+i*86400000).toISOString().slice(0,10)).filter(day=>!days.has(day));
  historyMissing=missingDates.length;coverageComplete=historyMissing===0;yesterdayHistory=days.has(yesterday);
 }
 if(scheduled&&dailyRan&&daily&&"retryAt" in daily&&typeof daily.retryAt==="string"&&Date.parse(daily.retryAt)>Date.now()){last.retryAt=daily.retryAt;last.retry_scope="provider";}
 const historyRetry=Date.parse(String(last.retryAt??""));
 const scope=last.retry_scope==="provider"||last.diagnostic_code==="AUTH"?"provider":"history";
 if(scheduled&&scope==="history"&&dailyRetryAt>Date.now()&&historyRetry>dailyRetryAt)last.retryAt=new Date(dailyRetryAt).toISOString();
 return NextResponse.json({...last,reports_processed:processed,coverage_complete:coverageComplete,
  ...(scheduled?{scheduler_v2:true,history_missing_days:historyMissing,missing_report_days:missingDates,yesterday_history_complete:yesterdayHistory,retry_scope:scope}:{}),
  ...(daily?{daily_sku:daily}:{}),
  ...(manual?{historical_period:request.nextUrl.searchParams.get('from')+' — '+request.nextUrl.searchParams.get('to')}:{})},
  {status,headers:{'Cache-Control':'no-store'}});
}
async function advance(request:NextRequest,manual=false){
 return exclusiveOperation("ozon-performance",()=>observeRoute("/api/agents/ozon-finance-ads",request,()=>executeAdvance(request,manual)),busyResponse);
}
/** Automatic daily CPC and serialized historical campaign report processing. */
async function executeSchedulerGet(request:NextRequest){
 const supplied=request.headers.get('authorization');
 const authorized=Boolean(supplied&&(
  (process.env.CRON_SECRET&&supplied==='Bearer '+process.env.CRON_SECRET)||
  (process.env.OZON_AD_CRON_SECRET&&supplied==='Bearer '+process.env.OZON_AD_CRON_SECRET)));
 if(!authorized)return NextResponse.json({ok:false,error:'Unauthorized'},{status:401});
 return advance(request);
}
/** Load exactly the historical campaign period the user selected, not yesterday. */
export async function POST(request:NextRequest){
 try{
  await financeAccess();
  const secret=process.env.CRON_SECRET;
  if(!secret)return NextResponse.json({error:'Не настроен CRON_SECRET'},{status:503});
  const body=await request.json().catch(()=>({})) as {from?:string;to?:string};
  const url=new URL(request.url);
  if(body.from||body.to){
   const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
   if(!body.from||!body.to||!valid(body.from)||!valid(body.to)||
      body.from>body.to||body.to>=today||
      Date.parse(body.to)-Date.parse(body.from)>30*86400000)
    return NextResponse.json({error:'Неверный период исторической рекламы: до 31 дня, без будущих дат'},{status:400});
   url.searchParams.set('from',body.from);url.searchParams.set('to',body.to);
  }
  const authRequest=new NextRequest(url,{headers:{authorization:'Bearer '+secret}});
  return advance(authRequest,!!(body.from&&body.to));
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Нет доступа'},{status:403});}
}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/ozon-finance-ads" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/ozon-finance-ads",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
