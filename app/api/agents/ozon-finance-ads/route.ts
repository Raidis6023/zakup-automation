import {refreshOzonTypes} from "@/lib/server/ozon-type-refresh";
import {getIntegrationStatuses} from "@/lib/integrations/secrets";
import {seedOzonAdvertising} from "@/lib/server/ozon-advertising-plan";
import {exclusiveOperation,busyResponse} from "@/lib/server/operation-guard";
import {observeRoute} from "@/lib/server/system-diagnostics";
import {NextRequest,NextResponse} from 'next/server';
import {runHistoricalAdvertising} from './worker';
import {runDailySkuAdvertising} from '../ozon-finance-ads-daily/worker';
import {financeAccess} from '../../../../lib/yandex/finance-access';
import {createAdminClient} from '../../../../lib/supabase/admin';
import {confirmedDailyCpc,liveReportPolling} from '@/lib/ozon/report-retry.mjs';
import {diagnosticFacts} from '@/infra/scheduler/diagnostics.mjs';
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=300;
const valid=(d:string)=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
type HistoryProgress={last_progress_at?:string|null;progress_day:string;campaigns_total:number|null;campaigns_confirmed:number|null;campaigns_pending:number|null;campaigns_failed:number|null;report_wait_minutes:number|null;report_requested_at:string|null;report_id:string|null;report_from:string|null;report_to:string|null};
async function readHistoryProgress(db:ReturnType<typeof createAdminClient>,day:string,last:Record<string,unknown>):Promise<HistoryProgress>{
 const result:HistoryProgress={progress_day:day,campaigns_total:null,campaigns_confirmed:null,campaigns_pending:null,campaigns_failed:null,report_wait_minutes:null,report_requested_at:null,report_id:null,report_from:null,report_to:null};
 // Exact single-day task counts. Do not mix campaign-day tasks from old
 // overlapping manual reports, or claim a zero before planning.
 const job=await db.from('ozon_finance_ad_sync_jobs').select('id').eq('account_key','main').eq('date_from',day).eq('date_to',day).maybeSingle();
 if(job.error)throw job.error;
 if(job.data){
  const count=()=>db.from('ozon_finance_ad_campaign_tasks').select('id',{count:'exact',head:true}).eq('job_id',job.data!.id).neq('status','archived');
  const [total,confirmed,failed,latest]=await Promise.all([
   count(),count().eq('status','complete').eq('metrics_ready',true),count().eq('status','failed'),
   db.from('ozon_finance_ad_campaign_tasks').select('updated_at').eq('job_id',job.data.id)
    .eq('status','complete').eq('metrics_ready',true).order('updated_at',{ascending:false}).limit(1).maybeSingle()
  ]);
  result.last_progress_at=latest.data?.updated_at??null;
  for(const r of [total,confirmed,failed])if(r.error)throw r.error;
  if(total.count!==null&&confirmed.count!==null&&failed.count!==null&&confirmed.count+failed.count<=total.count){
   result.campaigns_total=total.count;result.campaigns_confirmed=confirmed.count;result.campaigns_pending=total.count-confirmed.count;result.campaigns_failed=failed.count;
  }
 }
 // The current account UUID can belong to another day. Label its actual
 // period separately and only report an age for that exact UUID.
 const inflight=await db.from('ozon_finance_ad_campaign_tasks').select('report_uuid,day,date_to,updated_at').eq('status','requested').order('updated_at',{ascending:true}).limit(1).maybeSingle();
 if(inflight.error)throw inflight.error;
 if(inflight.data?.report_uuid){
  const item=inflight.data,age=liveReportPolling(item.updated_at,last.report_id===item.report_uuid?last.report_requested_at:undefined,Date.now());
  result.report_id=item.report_uuid;result.report_from=item.day;result.report_to=item.date_to;
  result.report_wait_minutes=age.waitMinutes;result.report_requested_at=age.requestedAt;
 }
 return result;
}
async function executeAdvance(request:NextRequest,manual=false){
 const started=Date.now(),scheduled=!!request.headers.get("X-Panda-Scheduler-Attempt")&&!manual;
 const v8=scheduled&&request.headers.get("X-Panda-Scheduler-Engine")==="8"&&request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/ozon-finance-ads"&&!!process.env.CRON_SECRET&&request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET;
 let dailyEvidence:ReturnType<typeof confirmedDailyCpc>=null;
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
  const readDaily=()=>db.from('ozon_finance_ad_sku_sync_status')
   .select('status,rows_saved,checked_at,last_error').eq('account_key','main')
   .eq('source','cpc_sku_current').eq('day',yesterday).maybeSingle();
  const {data:state,error}=await readDaily();
  if(error)throw error;
  const checked=state?.checked_at?Date.parse(state.checked_at):0;
  const cooldown=/Предварительные данные CPC|Нужны полные отчёты расходов и продаж/.test(state?.last_error??"")?15*60000:2*3600000;
  if(v8)dailyEvidence=confirmedDailyCpc(state,yesterday);
  if(state&&['complete','empty'].includes(state.status)&&(!v8||dailyEvidence))
   daily={ok:true,day:yesterday,rows_saved:state.rows_saved??0,state:'cached'};
  else if(state?.status==='failed'&&Date.now()-checked<cooldown&&(Date.parse((await getIntegrationStatuses()).ozonPerformance.updatedAt??'')||0)<=checked)
   {daily={ok:false,day:yesterday,rows_saved:state.rows_saved??0,state:'retry_cooldown'};dailyRetryAt=checked+cooldown;}
  else {dailyRan=true;daily=await runDailySkuAdvertising();
   if(v8&&daily.ok){const verified=await readDaily();if(verified.error)throw verified.error;dailyEvidence=confirmedDailyCpc(verified.data,yesterday);}
  }
 }
 let gaps:string[]=[];
 if(scheduled&&!dailyRan){
  try{
   await seedOzonAdvertising(today);
   const db=createAdminClient();
   if(typeof db.rpc==="function"){
     await refreshOzonTypes(db);
     const result=await db.rpc("ozon_requeue_missing_promotions",{p_today:today});
     if(result.error)throw result.error;
     const review=await db.rpc("ozon_review_cpc",{p_today:today});
     if(review.error)throw review.error;
     gaps=[...(result.data??[]),...(review.data??[])].map((x:{day:string})=>x.day);
   }
  }
  catch{return NextResponse.json({ok:false,scheduler_v2:true,daily_sku:daily,coverage_complete:false,diagnostic_code:"DATABASE",diagnostic_step:"advertising_plan",provider_http_status:null},{status:503});}
 }
 let processed=0,last:Record<string,unknown>=scheduled&&dailyRan?{ok:true,phase:'daily_sku_step',retry_scope:'history'}:{phase:'idle'},status=200;
 for(let i=0;i<18&&Date.now()-started<240000&&!(scheduled&&dailyRan);i++){
  const response=await runHistoricalAdvertising(request),result=await response.json() as Record<string,unknown>;
  last=result;status=response.status;
  if(result.phase==='report_saved')processed+=Number(result.batch_size??1);
  // A single UUID failure has its own retry in the task register.
  // Never export it as the deadline for the entire advertising lane.
  if(scheduled&&response.ok&&['report_terminal_error','job_deferred'].includes(String(result.phase))){
    delete last.report_retry_at;
    continue;
  }
  if(!response.ok||['idle','lease_or_cooldown','report_processing','sync_error','ozon_global_quota','cooldown','history_cooldown','report_terminal_error'].includes(String(result.phase)))break;
  // The protected database scheduler runs frequently. Never park a
  // Vercel function for 125s waiting for Ozon to generate a CSV. Poll the
  // UUID on the next scheduled invocation after provider cooldown instead.
  if(result.phase==='report_requested')break;
 }
 let coverageComplete=false,historyMissing=28,yesterdayHistory=false,missingDates:string[]=[];
 if(!manual){
  const from=new Date(Date.parse(yesterday+'T00:00:00Z')-27*86400000).toISOString().slice(0,10);
  const {data,error}=await createAdminClient().from('ozon_verified_ad_days').select('day').eq('account_key','main').gte('day',from).lte('day',yesterday);
  if(error)throw error;
  const days=new Set((data??[]).map(x=>x.day));
  missingDates=Array.from({length:28},(_,i)=>new Date(Date.parse(from+'T00:00:00Z')+i*86400000).toISOString().slice(0,10)).filter(day=>!days.has(day));
  // An older backfill must not inflate the rolling 28-day counter.
  for(const day of gaps)if(day>=from&&day<=yesterday&&!missingDates.includes(day))missingDates.push(day);
  missingDates.sort();
  historyMissing=missingDates.length;coverageComplete=historyMissing===0;yesterdayHistory=days.has(yesterday)&&!gaps.includes(yesterday);
 }
 if(scheduled&&dailyRan&&daily&&"retryAt" in daily&&typeof daily.retryAt==="string"&&Date.parse(daily.retryAt)>Date.now()){last.retryAt=daily.retryAt;last.retry_scope="provider";}
 const historyRetry=Date.parse(String(last.retryAt??""));
 const scope=last.retry_scope==="provider"||last.diagnostic_code==="AUTH"?"provider":"history";
 if(scheduled&&scope==="history"&&dailyRetryAt>Date.now()&&historyRetry>dailyRetryAt)last.retryAt=new Date(dailyRetryAt).toISOString();
 let historyProgress:HistoryProgress|null=null;
 if(v8&&historyMissing>0){
  const day=missingDates.includes(yesterday)?yesterday:missingDates.at(-1)!;
  // Counts are observational. A failed optional status read must not
  // fabricate campaign totals or change a verified CPC checkpoint.
  try{historyProgress=await readHistoryProgress(createAdminClient(),day,last);}catch{/* Unknown counts remain unknown. */}
 }
 const category=diagnosticFacts({...last,daily_sku:daily}).category;
 const dailyConfirmed=v8&&daily?.ok===true&&dailyEvidence?.day===yesterday;
 // A real historical 429 with its explicit deadline does not erase the
 // already verified daily CPC result. Keep the actual HTTP and provider
 // diagnostic; only the operational stage can be accepted with warning.
 const safeHistory=status===200&&last.ok===true&&["UNCONFIRMED","REPORT_NOT_READY","BUSY","RATE_LIMIT"].includes(category)||
  status===429&&category==="RATE_LIMIT"&&Date.parse(String(last.retryAt??""))>Date.now()&&historyMissing>0;
 const accepted=Boolean(dailyConfirmed&&safeHistory);
 const warning=accepted&&historyMissing>0?{kind:"OZON_ADVERTISING_PARTIAL",report_day:yesterday,daily_coverage:"cpc_verified",
  cpc_rows:dailyEvidence!.rows_saved,...(historyProgress??{})}:null;
 // The warning is about operational completion, not the Seller P&L or
 // ozon_verified_ad_days. Keep the historical worker and its lease alive.
 return NextResponse.json({...last,reports_processed:processed,coverage_complete:coverageComplete,
  ...(v8?{ozon_daily_confirmation:dailyConfirmed?dailyEvidence:{day:yesterday,state:"incomplete"},ozon_daily_accepted:accepted,
    warning_reports:warning?historyMissing:0,report_warning:warning,history_progress:historyProgress}:{}),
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
 // The ads lane also runs after the main finance stage has finished.
 if(process.env.CRON_SECRET && supplied==='Bearer '+process.env.CRON_SECRET &&
    request.headers.get("X-Panda-Scheduler-Engine")==="8"){
   try {
     const db=createAdminClient();
     const due=await db.rpc("ozon_late_seller_days");
     if(due.error)throw due.error;
     const dates=(due.data??[]).map((row:{day:string})=>row.day);
     if(dates.length){
       const {POST}=await import('../ozon-finance-sync/route');
       const start=Date.now();
       for(const day of dates){
         const job=await db.from("ozon_finance_page_jobs").select("status,updated_at")
            .eq("account_key","main").eq("day",day).maybeSingle();
         if(job.error)throw job.error;
         if(job.data?.status==="failed"&&Date.parse(job.data.updated_at)>Date.now()-3600000)continue;
         for(let i=0;i<10&&Date.now()-start<36000;i++){
           const response=await POST(new NextRequest(new URL('/api/agents/ozon-finance-sync',request.url),{
             method:'POST',headers:{authorization:supplied,'Content-Type':'application/json'},
             body:JSON.stringify({day,restart:i===0&&job.data?.status==="complete"})}));
           const progress=await response.json();
           if(!response.ok||!progress.ok){
             console.warn("Ozon Seller reconciliation deferred",day,response.status);
             break;
           }
           if(progress.done||progress.reset_cursor||progress.busy)break;
         }
       }
     }
   }catch{console.warn('Ozon late Seller refresh deferred');}
 }
 return advance(request);
}
/** Load exactly the historical campaign period the user selected, not yesterday. */
export async function POST(request:NextRequest){
 try{
  await financeAccess(undefined, "ozon", true);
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
