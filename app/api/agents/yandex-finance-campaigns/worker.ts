import { getIntegrationSecret } from "@/lib/integrations/secrets";
import {safeStackFrames} from '@/infra/scheduler/diagnostics.mjs';
import {createAdminClient} from '../../../../lib/supabase/admin';
import {parsePromotionPartial,bookedPromotionCost,PromotionParseError,type PromotionKind} from '../../../../lib/yandex/campaign-metrics';
import {encodePromotionWarning,readPromotionWarning} from '../../../../lib/yandex/promotion-warning';
class PromotionFailure extends Error {
 constructor(message:string,readonly code:string,readonly providerPath:string|null=null,readonly httpStatus:number|null=null,readonly retryAt:string|null=null,readonly regenerate=false,readonly subStatus:string|null=null){super(message)}
}
const retryTime=(minutes:number)=>new Date(Date.now()+minutes*60000).toISOString();
function providerPath(path:string){return path.startsWith('/v2/reports/info/')?'/v2/reports/info/{reportId}':path.startsWith('/v2/campaigns/')?'/v2/campaigns/{campaignId}':path.split('?')[0];}
async function yandex(path:string,body?:unknown){const keys=[...new Set(((await getIntegrationSecret("yandex_api_key_full"))??'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean))];if(keys.length!==1)throw new PromotionFailure('Проверьте YANDEX_API_KEY_FULL: нужен один ключ','AUTH');const r=await fetch('https://api.partner.market.yandex.ru'+path,{method:body?'POST':'GET',headers:{'Api-Key':keys[0],'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:AbortSignal.timeout(45000)});if(!r.ok){const raw=r.headers.get('retry-after'),at=raw&&/^\d+$/.test(raw)?Date.now()+Number(raw)*1000:Date.parse(raw??'');const retry=Number.isFinite(at)&&at>Date.now()&&at<Date.now()+7*86400000?new Date(at).toISOString():retryTime(r.status===401||r.status===403?360:15);throw new PromotionFailure('ЯМ: HTTP '+r.status,r.status===420||r.status===429?'RATE_LIMIT':r.status===401||r.status===403?'AUTH':'PROVIDER_HTTP',providerPath(path),r.status,retry,r.status===404&&path.startsWith('/v2/reports/info/'));}const d=await r.json();if(d.status==='ERROR')throw new PromotionFailure('ЯМ отклонил запрос рекламного отчёта','REPORT_REJECTED',providerPath(path),r.status);return d;}
async function bookedBoost(day:string,kind:PromotionKind){
 try{
  const db=createAdminClient(),snapshot=await db.from('yandex_finance_daily_snapshots').select('source_report_id').eq('snapshot_day',day).abortSignal(AbortSignal.timeout(2500)).maybeSingle();
  if(snapshot.error||!snapshot.data)return null;
  const sheet=kind==='shows'?'Буст продаж, оплата за показы':'Буст продаж, оплата за продажи';
  const lines:unknown[]=[];let carriedForward=false;
  for(let offset=0;offset<10000;offset+=1000){
   const q=await db.from('yandex_finance_daily_lines').select('payload,source_report_id').eq('snapshot_day',day).eq('payload->>source','expense').eq('payload->>sheet',sheet).order('line_index').range(offset,offset+999).abortSignal(AbortSignal.timeout(2500));
   if(q.error)return null;
   for(const row of q.data??[]){lines.push(row.payload);if(row.source_report_id!==snapshot.data.source_report_id)carriedForward=true;}
   if((q.data?.length??0)<1000){const result=bookedPromotionCost(lines,day,kind);return result?{...result,carried_forward:carriedForward}:null;}
  }
  return null;
 }catch{return null;}
}
export async function advancePromotion(scope?:{waitingFinanceId?:string;recheckFrom?:string;from?:string;to?:string;priority?:'oldest'|'newest'}, scheduled=false){
 const db=createAdminClient(),now=new Date().toISOString();let locked=false;type Task={day:string;kind:PromotionKind;status:string;report_id:string|null;error?:string|null;warning?:unknown};let task:Task|null=null;let phase='queue';
 // A repair owns only the missing offers. The published job and its
 // original report stay readable while the provider prepares a new file.
 type Repair={job:Task;summary:NonNullable<ReturnType<typeof readPromotionWarning>>};
 let repair:Repair|null=null;
 async function checkpointRepair(id:string|null,state:string,minutes:number){
  if(!repair)return;
  const {job,summary}=repair;
  const {metrics,...fields}=summary;
  const recheck={id,state,at:now,next:retryTime(minutes)};
  const legacy=!!job.error?.startsWith('PANDA_YM_SHOWS_WARNING_');
  const change=legacy?{error:encodePromotionWarning({...fields,recheck},metrics)}:{warning:{...fields,recheck}};
  const saved=await db.from('yandex_promotion_jobs').update({...change,updated_at:now})
   .eq('day',job.day).eq('kind','shows').eq('status','complete').eq('report_id',job.report_id).select('day').single();
  if(saved.error)throw saved.error;
 }
 try{
 const c=await db.from('yandex_promotion_control').update({locked_until:new Date(Date.now()+240000).toISOString()}).eq('id',1).or('locked_until.is.null,locked_until.lt.'+now).select('next_request_at,error').maybeSingle();if(c.error)throw c.error;if(!c.data)return {ok:true,phase:'busy'};locked=true;
 if(c.data.error&&c.data.next_request_at&&Date.parse(c.data.next_request_at)>Date.now())return {ok:true,phase:'cooldown',retryAt:c.data.next_request_at};
 // Always poll an existing provider report before generating anything new.
 // This is account-wide, even for manually selected date windows.
 const inflight=await db.from('yandex_promotion_jobs')
  .select('*').eq('status','requested')
  .order('updated_at',{ascending:true}).limit(1).maybeSingle();
 if(inflight.error)throw inflight.error;
 let candidate:Task|null=(inflight.data as Task|null)??null;
 if(scheduled&&scope?.recheckFrom){
  if(candidate)return {ok:true,phase:'busy',retryAt:retryTime(5)};
  const end=new Date(Date.now()+7*3600000-86400000).toISOString().slice(0,10);
  const jobs=await db.from('yandex_promotion_jobs').select('*').eq('kind','shows').eq('status','complete')
   .gte('day',scope.recheckFrom).lte('day',end).order('day',{ascending:false}).limit(1000);
  if(jobs.error)throw jobs.error;
  const checks:Repair[]=[];
  for(const job of (jobs.data??[]) as Task[]){
   const summary=readPromotionWarning(job);
   if(summary&&job.report_id)checks.push({job,summary});
  }
  repair=checks.find(x=>x.summary.recheck?.id)??checks.find(x=>!(Date.parse(x.summary.recheck?.next??'')>Date.now()))??null;
  if(!repair)return {ok:true,phase:'idle',retryAt:retryTime(12*60)};
  const pendingId=repair.summary.recheck?.id;
  if(pendingId&&Date.parse(repair.summary.recheck!.at)<Date.now()-6*3600000){
   await checkpointRepair(null,'expired',24*60);
   return {ok:true,phase:'checked',retryAt:retryTime(3)};
  }
  candidate={...repair.job,status:pendingId?'requested':'pending',report_id:pendingId??null};
 }
 // A live report must finish first. Otherwise, serve yesterday before stale
 // failed reports; retain the old retry queue rather than resetting it.
 if(scheduled&&!candidate&&!scope?.from&&scope?.priority!=="oldest"){
  const yesterday=new Date(Date.now()+7*3600000-86400000).toISOString().slice(0,10);
  const recent=await db.from("yandex_promotion_jobs").select("*").eq("status","pending").eq("day",yesterday).order("updated_at",{ascending:true}).limit(1).maybeSingle();
  if(recent.error)throw recent.error;
  candidate=(recent.data as Task|null)??null;
 }
 if(!candidate){
  // Recover at most one cooled-down failure per worker invocation. Oldest
  // failure first; its timestamp changes if it fails again, preventing starvation.
  let retry=db.from('yandex_promotion_jobs').select('*')
   .eq('status','failed').lte('updated_at',new Date(Date.now()-60*60000).toISOString()).order('updated_at',{ascending:true});
  if(scope?.from&&scope?.to)retry=retry.gte('day',scope.from).lte('day',scope.to);
  const old=await retry.limit(1).maybeSingle();if(old.error)throw old.error;
  if(old.data){
   const keep=!!old.data.report_id&&!/REPORT_GENERATION_FAILED|REPORT_NOT_FOUND|не смог сформировать рекламный отчёт/i.test(old.data.error??'');
   const reset=await db.from('yandex_promotion_jobs').update({status:keep?'requested':'pending',report_id:keep?old.data.report_id:null,updated_at:now}).eq('day',old.data.day).eq('kind',old.data.kind).eq('status','failed').select('*').maybeSingle();
   if(reset.error)throw reset.error;candidate=(reset.data as Task|null)??null;
  }
 }
 if(!candidate){
  const oldest=scope?.priority==='oldest'||!!(scope?.from&&scope?.to);
  let pending=db.from('yandex_promotion_jobs')
   .select('*').eq('status','pending')
   .order('day',{ascending:oldest}).order('kind');
  if(scope?.from&&scope?.to)pending=pending.gte('day',scope.from).lte('day',scope.to);
  const next=await pending.limit(1).maybeSingle();
  if(next.error)throw next.error;
  candidate=(next.data as Task|null)??null;
 }
 if(!candidate)return {ok:true,phase:'idle'};
 task=candidate;
 if(task.status==='pending'){
  // A fresh financial generation has priority for the one-report-at-a-time
  // plan. A stale *local* loading flag must not block advertising forever.
  // A report that still runs at the provider will be rejected and retried.
  const finance=await db.from('yandex_finance_reports')
   .select('id,phase,created_at,locked_until,next_request_at,date_to')
   .eq('status','loading').order('created_at',{ascending:false}).limit(1);
  if(finance.error)throw finance.error;
  const financeBusy=(finance.data??[]).some(x=>{
   const lease=x.locked_until?Date.parse(x.locked_until):0;
   if(lease>Date.now())return true;
   const age=Date.now()-Date.parse(x.created_at);
   // Only after a successful poll, outside the finance lease and generation interval.
   if(scheduled&&task&&scope?.waitingFinanceId&&scope.waitingFinanceId===x.id&&scope.from===task.day&&scope.to===task.day&&
    x.date_to<task.day&&['services_poll','orders_poll'].includes(x.phase)&&
    age>=15*60000&&Date.parse(x.next_request_at??'')>Date.now()+125000)return false;
   // Financial income/expense collection has priority across the *entire*
   // report-generation workflow. Otherwise every next promotion job creates
   // another provider UUID and the finance job remains at services_request
   // forever. An exceptionally stale finance job releases this preference.
   return ['services_request','orders_request','services_poll','orders_poll','order_units_pull'].includes(x.phase)
    &&age<90*60000;
  });
  if(financeBusy)return {ok:true,phase:'finance_loading'};
  if(c.data.next_request_at&&Date.parse(c.data.next_request_at)>Date.now())return {ok:true,phase:'cooldown',retryAt:c.data.next_request_at};
 phase='generate';
 const campaign=await yandex('/v2/campaigns/'+await getIntegrationSecret("yandex_campaign_id"));const businessId=campaign.campaign?.business?.id;if(!businessId)throw Error('Не найден businessId ЯМ');
 const format=task.kind==='shows'&&!/FORMAT=JSON\b/.test(task.error??'')?'JSON':'FILE';
 const generated=await yandex('/v2/reports/'+(task.kind==='sales'?'boost-consolidated':'shows-boost')+'/generate?format='+format,{businessId,dateFrom:task.day,dateTo:task.day,...(task.kind==='shows'?{attributionType:'CLICKS'}:{})});
 if(!generated.result?.reportId)throw new PromotionFailure('ЯМ не вернул reportId','REPORT_ID_MISSING',task.kind==='sales'?'/v2/reports/boost-consolidated/generate':'/v2/reports/shows-boost/generate',200);
 if(repair)await checkpointRepair(generated.result.reportId,'requested',3);
 else{
  const save=await db.from('yandex_promotion_jobs').update({status:'requested',report_id:generated.result.reportId,error:null,updated_at:now}).eq('day',task.day).eq('kind',task.kind);if(save.error)throw save.error;
 }
 const ctl=await db.from('yandex_promotion_control').update({next_request_at:new Date(Date.now()+125000).toISOString(),error:null}).eq('id',1);if(ctl.error)throw ctl.error;
 return {ok:true,phase:'requested',report_day:task.day,report_kind:task.kind,report_id:generated.result.reportId,retryAt:retryTime(3)};
 }
 phase='poll';
 const report=await yandex('/v2/reports/info/'+encodeURIComponent(task.report_id??'')),info=report.result;if(info?.status==='FAILED')throw new PromotionFailure('ЯМ не смог сформировать рекламный отчёт','REPORT_GENERATION_FAILED','/v2/reports/info/{reportId}',200,retryTime(60),true,['NO_DATA','TOO_LARGE','RESOURCE_NOT_FOUND'].includes(info.subStatus)?info.subStatus:null);if(info?.status!=='DONE')return {ok:true,phase:'waiting',report_day:task.day,report_kind:task.kind,report_id:task.report_id,retryAt:retryTime(3)};
 phase='download';
 const url=new URL(info.file);if(url.protocol!=='https:'||!['yandex.ru','yandex.net'].some(d=>url.hostname===d||url.hostname.endsWith('.'+d)))throw Error('Неподдерживаемый адрес рекламного отчёта ЯМ');
 const r=await fetch(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(60000)});if(!r.ok)throw new PromotionFailure('Не удалось скачать рекламный отчёт ЯМ','REPORT_DOWNLOAD_FAILED',null,r.status);const b=Buffer.from(await r.arrayBuffer());if(b.length>40*1024*1024)throw Error('Рекламный отчёт ЯМ превышает 40 МБ');
 phase='parse';
 const parsed=parsePromotionPartial(b,task.kind,scheduled),rows=parsed.rows;
 const warning=scheduled&&task.kind==='shows'&&parsed.issues.length?{
  code:'MISSING_EXPENSE' as const,
  missing_rows:parsed.issues.length,
  missing_offers:parsed.missingOffers,
  offers:parsed.issues.map(issue=>({offer_id:issue.offerId!,row:issue.row!})),
 }:null;
 phase='publish';
 // The optional warning column and nullable daily expense were introduced
 // together in one transaction. SELECT * also works on the original tables.
 const nativeWarning=Object.hasOwn(task,'warning');
 let dailyRows=warning&&!nativeWarning?rows.filter(row=>row.expense!==null):rows;
 if(repair){
  const ids=new Set(repair.summary.offers.map(x=>x.offer_id));
  const replacements=rows.filter(r=>ids.has(r.offer_id)&&r.expense!==null);
  if(warning||replacements.length!==ids.size){
   await checkpointRepair(null,'still_missing',7*24*60);
   return {ok:true,phase:'checked',report_day:task.day,report_kind:'shows',retryAt:retryTime(3)};
  }
  dailyRows=replacements;
 }
 for(let i=0;i<dailyRows.length;i+=500){const s=await db.from('yandex_promotion_daily').upsert(dailyRows.slice(i,i+500).map(x=>({...x,day:task!.day,kind:task!.kind})),{onConflict:'offer_id,day,kind'});if(s.error)throw s.error;}
 const booked=await bookedBoost(task.day,task.kind);
 if(parsed.costs||booked||parsed.issues.length){
  const known=rows.flatMap(row=>row.expense===null?[]:[row.expense]);
  const reconciliation={...parsed.costs,...(repair?{rechecked:true}:{}),booked_finance:booked?.amount??null,booked_finance_rows:booked?.rows??null,booked_carried_forward:booked?.carried_forward??null,booked_vs_campaign_actual:booked&&parsed.costs?booked.amount-parsed.costs.actual:null,report_day:task.day,report_kind:task.kind,report_id:task.report_id,format:parsed.format,known_offer_estimate:known.length||!warning?known.reduce((sum,n)=>sum+n,0):null,valid_offers:known.length,missing_rows:parsed.issues.length,missing_offers:parsed.missingOffers,...(warning?{warning,saved_offers:rows.length}:{}),source:'campaign_report_estimate_vs_actual'};
  const audit=await db.from('app_audit_events').insert({module:'system',action:'promotion_reconciliation',result:parsed.issues.length?'warning':'success',object_type:'system_route',object_id:'/api/agents/yandex-finance-campaigns-cron',title:'Сверка рекламного отчёта Яндекс Маркета',details:reconciliation});
  if(warning&&audit.error)throw audit.error;
 }
 if(parsed.issues.length&&!warning){phase='parse';throw parsed.issues[0];}
 // Persist terminal state and its warning together, only after all batches.
 const terminalError=warning&&!nativeWarning
  ?encodePromotionWarning(warning,rows.flatMap(row=>row.expense===null?[{...row,expense:null}]:[]))
  :null;
 const saved=await db.from('yandex_promotion_jobs').update({status:'complete',error:terminalError,...(nativeWarning?{warning}:{}),updated_at:now}).eq('day',task.day).eq('kind',task.kind).eq('status',repair?'complete':'requested').eq('report_id',repair?repair.job.report_id:task.report_id).select('day').single();
 if(saved.error)throw saved.error;
 await db.from('yandex_promotion_control').update({error:null}).eq('id',1);
 return {ok:true,phase:'saved',rows:rows.length,report_day:task.day,report_kind:task.kind,report_id:task.report_id,...(warning?{warning}:{})};
 }catch(e){
  const fault=e instanceof PromotionFailure?e:null;
  const code=fault?.regenerate&&fault.httpStatus===404?'REPORT_NOT_FOUND':fault?.code??(phase==='publish'||phase==='queue'?'DATABASE':phase==='parse'?'REPORT_PARSE_FAILED':phase==='download'?'REPORT_DOWNLOAD_FAILED':'NETWORK');
  const transient=code==='RATE_LIMIT'||code==='AUTH'||code==='NETWORK'||code==='PROVIDER_HTTP'&&!fault?.regenerate;
  // Per-report cooldown must not postpone other dates. Retain the global
  // 125-second generation interval and longer provider/account restrictions.
  const reportRetryAt=transient?(fault?.retryAt??retryTime(60)):retryTime(60);
  const retryAt=transient?reportRetryAt:retryTime(3);
  // Persist controlled diagnostics, not raw payloads or signed report links.
  const parse=e instanceof PromotionParseError?e:null;
  const error=code+(parse?' '+parse.code+(parse.field?' FIELD='+parse.field:'')+(parse.row?' ROW='+parse.row:'')+(parse.format?' FORMAT='+parse.format:''):'')+(fault?.subStatus?' '+fault.subStatus:'')+(fault?.httpStatus?' HTTP '+fault.httpStatus:'');
  if(locked){
   await db.from('yandex_promotion_control').update({error,next_request_at:retryAt}).eq('id',1);
   if(repair){
    if(!transient)await checkpointRepair(null,code,24*60);
   }else if(task){
    // Transient provider limits keep the in-flight task; terminal generation
    // errors release it. Non-generation failures retain the report for re-poll.
    const failure=db.from('yandex_promotion_jobs').update({status:transient?task.status:'failed',error,updated_at:new Date().toISOString(),...(fault?.regenerate||parse&&task.kind==='shows'?{report_id:null}:{})}).eq('day',task.day).eq('kind',task.kind).eq('status',task.status);
    await (task.report_id===null?failure.is('report_id',null):failure.eq('report_id',task.report_id));
   }
  }
  return {ok:false,phase,diagnostic_code:code,error,provider_http_status:fault?.httpStatus??null,provider_path:fault?.providerPath??null,report_day:task?.day??null,report_kind:task?.kind??null,report_id:task?.report_id??null,provider_sub_status:fault?.subStatus??null,report_retry_at:reportRetryAt,retryAt,stack:safeStackFrames(e)};
 }finally{if(locked)await db.from('yandex_promotion_control').update({locked_until:null}).eq('id',1);}
}
