import { getIntegrationSecret } from "@/lib/integrations/secrets";
import {NextRequest,NextResponse} from 'next/server';
import {financeAccess} from '../../../../lib/yandex/finance-access';
import {parseWorkbooks,readFinanceWorkbook} from '../../../../lib/yandex/finance-parser';
import {orderQuantities,savePrograms} from '../../../../lib/yandex/finance-orders';
import {validDate} from '../../../../lib/yandex/finance';
import {scheduledYandexFinance,YandexFinanceFault,financeHttpFault,financeProviderPath,financeRetryTime,financeFaultDetails,financeWait,financeTransportFault} from '@/lib/yandex/finance-sync-diagnostics';
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=300;
const base='https://api.partner.market.yandex.ru';
async function yandex(path:string,body?:unknown,scheduled=false){
 const keys=[...new Set(((await getIntegrationSecret("yandex_api_key_full"))??'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean))];if(keys.length!==1)throw scheduled?new YandexFinanceFault('AUTH',null,null,financeRetryTime(360)):new Error('Проверьте YANDEX_API_KEY_FULL: нужен один ключ');
 let r:Response;
 try{r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Api-Key':keys[0],'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(60000)});}
 catch(error){throw scheduled?financeTransportFault(error,financeProviderPath(path)):error;}
 if(!r.ok)throw scheduled?financeHttpFault(path,r):new Error('ЯМ: HTTP '+r.status+' при запросе '+path.split('?')[0]);
 if(!scheduled)return r.json();
 let data;try{data=await r.json();}catch{throw new YandexFinanceFault('PROVIDER_HTTP',financeProviderPath(path),r.status,financeRetryTime(15));}
 if(!data||typeof data!=='object'||data.status==='ERROR')throw new YandexFinanceFault('REPORT_REJECTED',financeProviderPath(path),r.status,financeRetryTime(15));
 return data;
}
async function download(url:string,scheduled=false){
 const u=new URL(url);if(u.protocol!=='https:'||!(u.hostname==='yandex.ru'||u.hostname.endsWith('.yandex.ru')||u.hostname==='yandex.net'||u.hostname.endsWith('.yandex.net')))throw new Error('Неподдерживаемый адрес отчёта ЯМ');
 let r:Response;
 try{r=await fetch(u,{cache:'no-store',signal:AbortSignal.timeout(60000)});}
 catch(error){throw scheduled?financeTransportFault(error,null):error;}
 if(!r.ok)throw scheduled?financeHttpFault('',r,true):new Error('Ошибка скачивания отчёта: '+r.status);const b=Buffer.from(await r.arrayBuffer());if(b.length>40*1024*1024)throw new Error('Отчёт превышает 40 МБ');return b;
}
export async function POST(req:NextRequest){
 const scheduled=scheduledYandexFinance(req);
 let lockedId:string|null=null,diagnosticStep='finance_token';
 let diagnosticJob:Record<string,unknown>|null=null,period:{from:string;to:string}|undefined;
 let db:Awaited<ReturnType<typeof financeAccess>>|null=null;
 try{
  db=await financeAccess(req, "yandex", true);diagnosticStep='finance_job_read';const input=await req.json();
  if(input.action==='start'){
   const {from,to}=input;
   const lastFullDay=new Date(Date.now()+7*3600000-86400000).toISOString().slice(0,10);
   if(!validDate(from)||!validDate(to)||from>to||Date.parse(to)-Date.parse(from)>90*86400000||to>lastFullDay)
    return NextResponse.json({error:'Выберите период не более 91 дня, без будущих дат. Последний полный день: '+lastFullDay},{status:400});
   period={from,to};
   const {data:active,error:findError}=await db.from('yandex_finance_reports').select('id,date_from,date_to,status,phase').eq('status','loading').order('created_at',{ascending:false}).limit(1).maybeSingle();if(findError)throw findError;if(active)return NextResponse.json(active);
   // Retry a failed XLSX parse from the saved provider reports instead of
   // consuming the shared report-generation quota all over again.
   const previous=await db.from('yandex_finance_reports')
    .select('id,status,phase,date_from,date_to,report_id')
    .eq('date_from',from).eq('date_to',to).eq('status','failed').eq('phase','orders_poll')
    .not('report_id','is',null).not('services_base64','is',null)
    .order('created_at',{ascending:false}).limit(1).maybeSingle();
   if(previous.error)throw previous.error;
   if(previous.data){
    diagnosticJob=previous.data;diagnosticStep='finance_job_create';
    const retry=await db.from('yandex_finance_reports').update({
     status:'loading',error:null,locked_until:null,next_request_at:null
    }).eq('id',previous.data.id).eq('status','failed')
     .select('id,status,phase,date_from,date_to').maybeSingle();
    if(retry.error)throw retry.error;
    if(retry.data)return NextResponse.json(retry.data);
   }
   diagnosticStep='finance_job_create';
   const {data,error}=await db.from('yandex_finance_reports').insert({date_from:from,date_to:to,status:'loading',phase:'services_request'}).select('id,status,phase,date_from,date_to').single();if(error)throw error;return NextResponse.json(data);
  }
  if(input.action!=='advance'||!/^[-a-f0-9]{36}$/.test(input.id??''))return NextResponse.json({error:'Некорректный запрос'},{status:400});
  const id=String(input.id),now=new Date().toISOString();diagnosticJob={id};
  const {data:job,error:readError}=await db.from('yandex_finance_reports').select('id,status,phase,date_from,date_to,report_id,next_request_at,error,order_state,business_id').eq('id',id).single();if(readError)throw readError;if(!job)throw new Error('Задание не найдено');diagnosticJob=job;if(job.status!=='loading')return NextResponse.json(job);
  diagnosticStep='finance_job_lock';
  const {data:claim,error:claimError}=await db.from('yandex_finance_reports').update({locked_until:new Date(Date.now()+420000).toISOString()}).eq('id',id).eq('status','loading').or('locked_until.is.null,locked_until.lt.'+now).select('id').maybeSingle();if(claimError)throw claimError;if(!claim)return NextResponse.json(scheduled?financeWait({...job,busy:true},'BUSY','finance_job_lock',financeRetryTime(1)):{...job,busy:true});lockedId=id;
  async function update(patch:Record<string,unknown>){diagnosticStep='finance_checkpoint';const {error}=await db!.from('yandex_finance_reports').update(patch).eq('id',id);if(error)throw error;Object.assign(job!,patch);}
  if(scheduled&&job.next_request_at&&Date.parse(job.next_request_at)>Date.now())return NextResponse.json(financeWait(job,'REPORT_NOT_READY','finance_checkpoint',job.next_request_at));
  if(job.phase==='services_request'||job.phase==='orders_request'){
   if(job.next_request_at&&Date.parse(job.next_request_at)>Date.now())return NextResponse.json(job);
   diagnosticStep='finance_job_read';
   const promotion=await db.from('yandex_promotion_jobs').select('day').eq('status','requested').limit(1);if(promotion.error)throw promotion.error;if(promotion.data.length)return NextResponse.json(scheduled?financeWait({...job,waiting_for:'promotion_report'},'BUSY','finance_report_generate',financeRetryTime(3)):{...job,waiting_for:'promotion_report'});
   const control=await db.from('yandex_promotion_control').select('next_request_at').eq('id',1).maybeSingle();if(control.error)throw control.error;if(control.data?.next_request_at&&Date.parse(control.data.next_request_at)>Date.now())return NextResponse.json(scheduled?financeWait(job,'BUSY','finance_report_generate',control.data.next_request_at):job);
   const services=job.phase==='services_request';
   diagnosticStep='finance_provider';
   const campaign=await yandex('/v2/campaigns/'+await getIntegrationSecret("yandex_campaign_id"),undefined,scheduled);const businessId=campaign.campaign?.business?.id;if(!businessId)throw scheduled?new YandexFinanceFault('REPORT_REJECTED','/v2/campaigns/{campaignId}',200):new Error('Не найден businessId');
   diagnosticStep='finance_report_generate';
   const generatePath='/v2/reports/'+(services?'united-marketplace-services':'united-orders')+'/generate';
   // If the creation response is lost, the provider may already own a
   // report. Keep this job and reserve the normal quota interval before POST.
   if(scheduled){await update({next_request_at:financeRetryTime(3)});diagnosticStep='finance_report_generate';}
   const report=await yandex(generatePath+'?format=FILE&language=RU',{businessId,dateFrom:job.date_from,dateTo:job.date_to},scheduled);if(!report.result?.reportId)throw scheduled?new YandexFinanceFault('REPORT_ID_MISSING',generatePath,200,financeRetryTime(15)):new Error('ЯМ не вернул reportId');
   await update({business_id:businessId,phase:services?'services_poll':'orders_poll',report_id:report.result.reportId,[services?'services_report_id':'orders_report_id']:report.result.reportId,next_request_at:new Date(Date.now()+125000).toISOString()});
   if(scheduled)return NextResponse.json(financeWait(job,'REPORT_NOT_READY','finance_report_generate',job.next_request_at!,generatePath,200,'PENDING'));
  }else if(job.phase==='services_poll'||job.phase==='orders_poll'){
   diagnosticStep='finance_report_poll';
   if(scheduled&&!job.report_id)throw new YandexFinanceFault('REPORT_ID_MISSING','/v2/reports/info/{reportId}',null,financeRetryTime(15),null,true);
   const report=await yandex('/v2/reports/info/'+encodeURIComponent(job.report_id??''),undefined,scheduled);const info=report.result;
   if(info?.status==='FAILED')throw scheduled?new YandexFinanceFault('REPORT_GENERATION_FAILED','/v2/reports/info/{reportId}',200,financeRetryTime(60),['NO_DATA','TOO_LARGE','RESOURCE_NOT_FOUND'].includes(info.subStatus)?info.subStatus:'FAILED',true):new Error('ЯМ не смог сформировать отчёт');
   if(scheduled&&['PENDING','PROCESSING'].includes(info?.status)){
    const delay=typeof info.estimatedGenerationTime==='number'&&Number.isFinite(info.estimatedGenerationTime)?Math.max(180000,Math.min(3600000,info.estimatedGenerationTime)):180000;
    const retryAt=new Date(Date.now()+delay).toISOString();await update({next_request_at:retryAt});
    return NextResponse.json(financeWait(job,'REPORT_NOT_READY','finance_report_poll',retryAt,'/v2/reports/info/{reportId}',200,info.status));
   }
   if(scheduled&&info?.status!=='DONE')throw new YandexFinanceFault('REPORT_REJECTED','/v2/reports/info/{reportId}',200,financeRetryTime(15));
   if(info?.status==='DONE'){
    diagnosticStep='finance_download';
    if(!info.file)throw new Error('Нет файла готового отчёта');const binary=await download(info.file,scheduled);
    if(job.phase==='services_poll')await update({services_base64:binary.toString('base64'),phase:'orders_request',...(scheduled?{next_request_at:null}:{})});
    else{
     diagnosticStep='finance_job_read';
     const {data:saved,error}=await db.from('yandex_finance_reports').select('services_base64').eq('id',id).single();if(error)throw error;if(!saved?.services_base64)throw new Error('Не сохранён отчёт услуг');
     diagnosticStep='finance_parse';
     let missingSheets:string[]=[];
     const lines=parseWorkbooks(
      readFinanceWorkbook(Buffer.from(saved.services_base64,'base64'),'services'),
      readFinanceWorkbook(binary,'orders'),
      missing=>{missingSheets=missing;}
     );
     const {orderFacts,saveMissingPrograms}=await import('@/lib/yandex/report-evidence');
     const evidence=orderFacts(lines,String(job.business_id),job.date_from,job.date_to);
     await saveMissingPrograms(db,evidence.programs);
     const warning=missingSheets.length?'Предупреждение: ЯМ не включил листы услуг: '+missingSheets.map(name=>name.startsWith('Платное хранение')?'Платное хранение':name).join('; ')+'. Их суммы не подтверждены; проверьте источник.':null;
     if(warning)console.warn('[yandex-finance] '+warning);
     diagnosticStep='finance_staging';
     const removed=await db.from('yandex_finance_lines').delete().eq('report_id',id);if(removed.error)throw removed.error;
     for(let i=0;i<lines.length;i+=500){const {error}=await db.from('yandex_finance_lines').insert(lines.slice(i,i+500).map((payload,j)=>({report_id:id,line_index:i+j,payload})));if(error)throw error;}
     const count=await db.from('yandex_finance_lines').select('*',{count:'exact',head:true}).eq('report_id',id);if(count.error)throw count.error;if(count.count!==lines.length)throw new Error('Не совпало количество сохранённых строк');
     await update({phase:'order_units_pull',line_count:lines.length,services_base64:null,order_state:{},error:warning,...(scheduled?{next_request_at:null}:{})});
     if(scheduled)return NextResponse.json(financeWait(job,'REPORT_NOT_READY','finance_checkpoint',financeRetryTime(1)));
    }
   }
  }
  if(job.phase==='order_units_pull'){
   diagnosticStep='orders_provider';
   const endExclusive=new Date(Date.parse(job.date_to)+86400000).toISOString().slice(0,10);
   const business=job.business_id;if(!business)throw new Error('Не сохранён businessId для выгрузки заказанных единиц');
   let state=(job.order_state??{}) as {from?:string;end?:string;pageToken?:string;pages?:number};
   const pullStarted=Date.now();
   // A browser request used to pull exactly one 50-order page. Any tab sleep,
   // navigation or flaky connection left the report stuck. Pull a safe batch
   // server-side and checkpoint every page so one click can finish the period.
   for(let batch=0;batch<24&&Date.now()-pullStarted<180000;batch++){
    const windowFrom=state.from??job.date_from;
    const windowEnd=state.end??new Date(Math.min(Date.parse(windowFrom)+30*86400000,Date.parse(endExclusive))).toISOString().slice(0,10);
    const query=new URLSearchParams({limit:'50'});if(state.pageToken)query.set('pageToken',state.pageToken);
    diagnosticStep='orders_provider';
    const response=await yandex(`/v1/businesses/${business}/orders?${query}`,{dates:{creationDateFrom:windowFrom,creationDateTo:windowEnd},fake:false},scheduled);
    diagnosticStep='orders_parse';
    const quantities=orderQuantities(response).filter(o=>o.order_date>=windowFrom&&o.order_date<windowEnd);
    diagnosticStep='orders_write';
    if(quantities.length){
     await savePrograms(db,response,new Set(quantities.map(o=>o.order_id)));
     const {error}=await db.from('yandex_finance_order_quantities').upsert(quantities.map(o=>({...o,report_id:id})),{onConflict:'report_id,order_id,item_id'});if(error)throw error;}
    const next=response.paging?.nextPageToken,pages=(state.pages??0)+1;
    diagnosticStep='orders_parse';
    if(next&&next===state.pageToken)throw new Error('ЯМ повторил токен страницы заказов');
    if(next)state={from:windowFrom,end:windowEnd,pageToken:next,pages};
    else if(windowEnd<endExclusive)state={from:windowEnd,pages};
    else {await update({status:'ready',phase:'done',order_units_complete:true,order_state:{pages},completed_at:new Date().toISOString(),...(scheduled?{next_request_at:null}:{})});
     try{
      const {repairRecent}=await import('@/lib/yandex/cancellation-repair');
      await repairRecent(db,job.date_from,job.date_to,scheduled);
     }catch{console.warn('[yandex] Сверка отмен FBS не завершена. Сохранённые данные доступны.');}
     // The scheduled cron owns publication. A failed transactional publish
     // must not change this verified source back to failed or erase its warning.
     if(!scheduled){const publish=await db.rpc('finance_publish_yandex_daily',{p_report_id:id});if(publish.error)throw Error('Не удалось опубликовать дневные данные: '+publish.error.message);}break;}
    await update({order_state:state});
    await new Promise(resolve=>setTimeout(resolve,350));
   }
  }
  const safe={...job};delete (safe as Record<string,unknown>).services_base64;return NextResponse.json(safe);
 }catch(e){
  if(scheduled){
   const facts=financeFaultDetails(e,diagnosticStep,diagnosticJob,period);
   if(db&&lockedId&&diagnosticJob?.status==='loading'){
    // Preserve the workbook, provider identity, order cursor and omitted
    // service-sheet warning. Only a definitive provider terminal state may
    // reset the failed report's own generation phase.
    const fault=e instanceof YandexFinanceFault?e:null;
    const phase=diagnosticJob.phase;
    const reset=fault?.regenerate&&['services_poll','orders_poll'].includes(String(phase));
    const retryAt=new Date(Math.max(Date.parse(facts.retryAt),Date.parse(String(diagnosticJob.next_request_at??''))||0)).toISOString();
    try{
     const saved=await db.from('yandex_finance_reports').update({next_request_at:retryAt,
      ...(reset?{phase:phase==='services_poll'?'services_request':'orders_request',report_id:null,[phase==='services_poll'?'services_report_id':'orders_report_id']:null}:{})
     }).eq('id',lockedId).eq('status','loading');
     if(saved.error)throw saved.error;
     facts.retryAt=retryAt;facts.report_retry_at=retryAt;
    }catch(error){return NextResponse.json(financeFaultDetails(error,'finance_checkpoint',diagnosticJob,period),{status:503});}
   }
   return NextResponse.json(facts,{status:facts.provider_http_status===420||facts.provider_http_status===429?facts.provider_http_status:facts.diagnostic_code==='AUTH'?(facts.provider_http_status===401?401:403):facts.diagnostic_code==='DATABASE'?503:502});
  }
const raw=e instanceof Error?e.message:'Ошибка загрузки';const error=raw.replace(/ACMA:[^\s"\\]+/g,'[скрыто]');if(db&&lockedId)await db.from('yandex_finance_reports').update({status:'failed',error}).eq('id',lockedId);return NextResponse.json({error},{status:500});
 }finally{if(db&&lockedId){if(scheduled){try{await db.from('yandex_finance_reports').update({locked_until:null}).eq('id',lockedId);}catch{/* Existing lease expiry remains binding. */}}else await db.from('yandex_finance_reports').update({locked_until:null}).eq('id',lockedId);}}
}

