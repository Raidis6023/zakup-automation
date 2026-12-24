import { recoveryStart, earlierRecoveryEnd, financeDays } from "@/lib/server/november-finance-recovery";
import {NextRequest,NextResponse} from 'next/server';
import {createAdminClient} from '../../../../lib/supabase/admin';
import {POST as handleFinanceSync} from '../yandex-finance-sync/route';
import {advancePromotion} from '../yandex-finance-campaigns/worker';
import {scheduledYandexFinance,financeFaultDetails,financeStepDetails,YandexFinanceStepError,financeRetryTime,financeWait} from '@/lib/yandex/finance-sync-diagnostics';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=300;
type Job={id:string;status:string;phase:string;date_from:string;date_to:string;next_request_at?:string|null;waiting_for?:string;busy?:boolean;error?:string;report_id?:string|null;order_state?:{pages?:number};diagnostic_code?:string;retryAt?:string|null;[key:string]:unknown};
const shift=(d:string,n:number)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
async function step(req:NextRequest,body:object):Promise<Job>{
 const request=new NextRequest(new URL('/api/agents/yandex-finance-sync',req.url),{method:'POST',
 headers:{authorization:req.headers.get('authorization')??'','content-type':'application/json',...(scheduledYandexFinance(req)?{
  'X-Panda-Scheduler-Engine':'8','X-Panda-Scheduler-Route':'/api/agents/yandex-finance-cron','X-Panda-Scheduler-Attempt':req.headers.get('X-Panda-Scheduler-Attempt')!
 }: {})},body:JSON.stringify(body)});
 const response=await handleFinanceSync(request);let data;
 try{data=await response.json();}catch(error){if(scheduledYandexFinance(req))throw new YandexFinanceStepError(response.ok?502:response.status,{});throw error;}
 if(scheduledYandexFinance(req)&&(!data||typeof data!=='object'||Array.isArray(data)))throw new YandexFinanceStepError(response.ok?502:response.status,{});
 if(!response.ok){if(scheduledYandexFinance(req))throw new YandexFinanceStepError(response.status,data);throw Error(String(data.error??'Ошибка финансовой выгрузки ЯМ'));}
 return data as Job;
}
async function executeSchedulerGet(req:NextRequest){
 const auth=req.headers.get('authorization');
 if(!auth||!((process.env.CRON_SECRET&&auth==='Bearer '+process.env.CRON_SECRET)||
   (process.env.YANDEX_FINANCE_CRON_SECRET&&auth==='Bearer '+process.env.YANDEX_FINANCE_CRON_SECRET)))
  return reply({ok:false,error:'Unauthorized'},401);
 const scheduled=scheduledYandexFinance(req);
 let diagnosticStep='finance_job_read',job:Job|undefined,period:{from:string;to:string}|undefined;
 try{
  const db=createAdminClient();
  const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  const rollingFrom=shift(today,-28), rollingTo=shift(today,-1);
  let from=rollingFrom, to=rollingTo;period={from,to};diagnosticStep='finance_coverage';
  const olderDays=financeDays(recoveryStart,earlierRecoveryEnd(rollingFrom));
  const background=scheduled&&req.headers.get('X-Panda-Scheduler-Background')==='1';
  let refreshAfter:string|undefined;
  if(scheduled){
   from=rollingTo;
   if(background){
    const history=await db.from('yandex_finance_daily_snapshots').select('snapshot_day,captured_at')
     .in('snapshot_day',[...olderDays,...financeDays(rollingFrom,rollingTo)]);
    if(history.error)throw history.error;
    const saved=new Map<string,string>((history.data??[]).map(row=>[row.snapshot_day,row.captured_at]));
    if(!saved.has(rollingTo))return reply({ok:false,daily_missing:true,coverage_complete:false,to:rollingTo},503);
    const missing=[...financeDays(rollingFrom,rollingTo).reverse(),...olderDays].find(d=>!saved.has(d));
    const midnight=Date.parse(today+'T00:00:00+07:00');
    const correction=[2,3,6,9,16,23,28].map(age=>shift(today,-age))
     .find(d=>Date.parse(saved.get(d)??'')<midnight);
    const next=missing??correction;
    if(!next)return reply({ok:true,phase:'cached',from,to,coverage_complete:true,history_done:true});
    from=to=next;
    if(!missing)refreshAfter=new Date(midnight).toISOString();
   }
  }else if (olderDays.length) {
   const {data,error}=await db.from('yandex_finance_daily_snapshots')
    .select('snapshot_day').in('snapshot_day',olderDays);
   if(error)throw error;
   const covered=new Set((data??[]).map(row=>row.snapshot_day));
   const missing=olderDays.filter(day=>!covered.has(day));
   if(missing.length){from=missing[0];to=[rollingTo,shift(from,31)].sort()[0];}
  }
  period={from,to};
  let missingDays:string[]=[];
  async function coverageComplete(){
   diagnosticStep='finance_coverage';
   const {data,error}=await db.from('yandex_finance_daily_snapshots').select('snapshot_day').gte('snapshot_day',from).lte('snapshot_day',to);
   if(error)throw error;
   const observed=new Set((data??[]).map(x=>x.snapshot_day));
   missingDays=financeDays(from,to).filter(day=>!observed.has(day));
   return missingDays.length===0;
  }
  diagnosticStep='finance_job_read';
  const active=await db.from('yandex_finance_reports').select('id,status,phase,date_from,date_to,next_request_at,report_id,order_state')
   .eq('status','loading').order('created_at',{ascending:false}).limit(1).maybeSingle();
  if(active.error)throw active.error;
  if(active.data){
   job=active.data as Job;
   if(background){from=job.date_from;to=job.date_to;}
  }
  else{
   let readyQuery=db.from('yandex_finance_reports').select('id,date_from,date_to,status,phase,report_id').eq('status','ready');
   if(scheduled)readyQuery=readyQuery.eq('order_units_complete',true);
   if(background)readyQuery=readyQuery.eq('date_from',from).eq('date_to',to);
   if(refreshAfter)readyQuery=readyQuery.gte('created_at',refreshAfter);
   const ready=await readyQuery.lte('date_from',from).gte('date_to',to).order('created_at',{ascending:false}).limit(1).maybeSingle();
   if(ready.error)throw ready.error;
   if(ready.data){
    job=ready.data as Job;diagnosticStep='finance_coverage';
    const snapshot=await db.from('yandex_finance_daily_snapshots').select('source_report_id').eq('snapshot_day',to).maybeSingle();
    if(snapshot.error)throw snapshot.error;
    // Never replay an older, broad report over newer daily publications.
    if(!snapshot.data||!(await coverageComplete())||
       ((!scheduled||refreshAfter)&&snapshot.data.source_report_id!==ready.data.id)){
     diagnosticStep='finance_publish';
     const published=await db.rpc('finance_publish_yandex_daily',{p_report_id:ready.data.id});
     if(published.error)throw published.error;
    }
    const covered=await coverageComplete();
    if(scheduled&&!covered)return reply({...financeWait(job,'REPORT_RECONCILIATION','finance_coverage',financeRetryTime(15)),phase:'cached',from,to,coverage_complete:false,missing_report_days:missingDays});
    return reply({ok:true,phase:'cached',from,to,report_id:ready.data.id,coverage_complete:covered});
   }
   // A background correction must not occupy the provider's single slot
   // between every pair of daily advertising attempts. Never preempt finance.
   if(background){
    const ads=await db.from("yandex_promotion_jobs").select("kind,status")
     .eq("day",rollingTo).in("status",["pending","requested"]).limit(2);
    if(ads.error)throw ads.error;
    if(ads.data?.length){
     const result=await advancePromotion({from:rollingTo,to:rollingTo},true);
     if(result.ok&&["requested","waiting","saved","busy","cooldown"].includes(String(result.phase))){
      return reply({ok:true,phase:"promotion_turn",from,to,coverage_complete:false,
       retryAt:financeRetryTime(3)});
     }
    }
   }
   diagnosticStep='finance_job_create';
   job=await step(req,{action:'start',from,to});
  }
  const until=Date.now()+245000;let steps=0,promotionPolled=false;
  while(job.status==='loading'&&steps<60&&Date.now()<until){
   if(scheduled&&Date.parse(job.retryAt??'')>Date.now())break;
   if(job.busy)break;
   if(job.waiting_for){
    // A previously generated promotion report blocks finance generation at
    // provider level. Poll that specific UUID once, but NEVER generate a new
    // promotion while finance is pending. Prevents indefinite finance starvation.
    if(job.waiting_for==='promotion_report'&&!promotionPolled&&req.headers.get('X-Panda-Scheduler-Engine')!=='8'){
     promotionPolled=true;
     const existing=await db.from('yandex_promotion_jobs').select('day')
      .eq('status','requested').limit(1).maybeSingle();
     if(existing.error)throw existing.error;
     if(existing.data){
      const result=await advancePromotion(undefined,Boolean(req.headers.get('X-Panda-Scheduler-Attempt')));
      if(result.ok&&result.phase==='saved'){
       // Respect the account's shared report-generation cooldown before
       // advancing finance. The next scheduler tick will resume.
       const ctl=await db.from('yandex_promotion_control').select('next_request_at').eq('id',1).maybeSingle();
       if(ctl.error)throw ctl.error;
       if(ctl.data?.next_request_at&&Date.parse(ctl.data.next_request_at)>Date.now())break;
       job={...job,waiting_for:undefined};
       continue;
      }
     }
    }
    break;
   }
   const retry=job.next_request_at?Date.parse(job.next_request_at):0;
   if(retry>Date.now()){
    if(req.headers.get('X-Panda-Scheduler-Engine')==='8')break;
    const delay=Math.min(10000,retry-Date.now(),until-Date.now()-10000);
    if(delay<=0)break;
    await new Promise(resolve=>setTimeout(resolve,delay));
    continue;
   }
   const phase=job.phase;diagnosticStep='finance_provider';job=await step(req,{action:'advance',id:job.id});steps++;
   // A successful poll of an older correction leaves a provider wait window.
   // Keep its UUID and deadline intact, and give yesterday one bounded turn.
   if(background&&job.date_to<rollingTo&&job.diagnostic_step==="finance_report_poll"&&
    job.diagnostic_code==="REPORT_NOT_READY"&&["PENDING","PROCESSING"].includes(String(job.provider_sub_status))){
    const ads=await db.from("yandex_promotion_jobs").select("kind,status")
     .eq("day",rollingTo).in("status",["pending","requested"]).limit(2);
    if(ads.error)throw ads.error;
    if(ads.data?.length)await advancePromotion({from:rollingTo,to:rollingTo,waitingFinanceId:job.id},true);
   }
   // v8 advances one bounded worker step at a time. Never chain two
   // long order pulls or poll the provider in a synchronous tight loop.
   if(scheduled)break;
   if(job.status==='loading'&&job.phase===phase&&!job.busy){
    // A generation phase with no state change is usually rate-limited by a
    // DIFFERENT report. Release the function slot instead of spinning 4 min.
    if(['services_request','orders_request'].includes(phase))break;
    await new Promise(resolve=>setTimeout(resolve,Math.min(3000,Math.max(0,until-Date.now()-10000))));
   }
  }
  if(job.status==='ready'){
   diagnosticStep='finance_publish';
   const published=await db.rpc('finance_publish_yandex_daily',{p_report_id:job.id});
   if(published.error)throw published.error;
  }
  const covered=await coverageComplete();
  if(scheduled&&job.status==='loading'){
   const retryAt=Date.parse(job.retryAt??'')>Date.now()?job.retryAt!:Date.parse(job.next_request_at??'')>Date.now()?job.next_request_at!:financeRetryTime(3);
   const fields=financeWait(job,job.diagnostic_code??(job.busy||job.waiting_for?'BUSY':'REPORT_NOT_READY'),String(job.diagnostic_step??'finance_checkpoint'),retryAt,
    typeof job.provider_path==='string'?job.provider_path:null,typeof job.provider_http_status==='number'?job.provider_http_status:null,typeof job.provider_sub_status==='string'?job.provider_sub_status:null);
   // No internal job payload or page token crosses the scheduler boundary.
   return reply({ok:true,status:job.status,phase:job.phase,component:'finance',finance_phase:job.phase,finance_job_id:job.id,report_id:job.report_id??null,
    report_from:job.date_from,report_to:job.date_to,from:job.date_from,to:job.date_to,pages:job.order_state?.pages??null,steps,coverage_complete:covered,missing_report_days:missingDays,
    diagnostic_code:fields.diagnostic_code,diagnostic_step:fields.diagnostic_step,provider_path:fields.provider_path,provider_http_status:fields.provider_http_status,
    provider_sub_status:fields.provider_sub_status,retryAt,report_retry_at:retryAt,waiting_for:job.waiting_for??null});
  }
  if(scheduled&&job.status==='ready'&&!covered)return reply({ok:true,status:'ready',phase:job.phase,component:'finance',finance_phase:job.phase,finance_job_id:job.id,report_id:job.report_id??null,
   report_from:job.date_from,report_to:job.date_to,from:job.date_from,to:job.date_to,coverage_complete:false,
   diagnostic_code:'REPORT_RECONCILIATION',diagnostic_step:'finance_coverage',missing_report_days:missingDays,retryAt:financeRetryTime(15)});
  return reply({ok:job.status!=='failed',phase:job.phase,status:job.status,report_id:job.id,steps,from:job.date_from,to:job.date_to,coverage_complete:covered,retryAt:job.next_request_at??null,waiting_for:job.waiting_for??null});
 }catch(error){
  if(!scheduled)return reply({ok:false,error:error instanceof Error?error.message:'Ошибка автозагрузки ЯМ'},503);
  const facts=error instanceof YandexFinanceStepError?financeStepDetails(error,job,period):financeFaultDetails(error,diagnosticStep,job,period);
  return reply(facts,error instanceof YandexFinanceStepError?error.http:503);
 }
}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/yandex-finance-cron" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/yandex-finance-cron",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
