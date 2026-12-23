import {factVersion,orderFacts,saveMissingPrograms,type Fact} from './report-evidence';
import {getIntegrationSecret} from '../integrations/secrets';
import {parseOrderRows,readFinanceWorkbook} from './finance-parser';
import {reportDeliveries} from './delivery-ledger';
import {checkReturns} from './return-check';
type Db=ReturnType<typeof import('../supabase/admin').createAdminClient>;

export async function refreshDeliveries(db:Db,through:string,prior=false,range?:{from:string;to:string}){
 // Re-read the previous month separately to check older orders even if
 // the provider returned a shortened or incomplete long report.
 const month=Date.parse(through.slice(0,7)+'-01');
 const to=range?.to??(prior?new Date(month-86400000).toISOString().slice(0,10):through);
 const from=range?.from??(prior?to.slice(0,7)+'-01':new Date(Date.parse(to)-84*86400000).toISOString().slice(0,10));
 const jobs=await db.from('panda_ym_delivery_batches').select('report_ref,requested_at,first_fact:order_facts->0')
  .eq('date_from',from).eq('date_to',to)
  .or('deliveries.is.null,order_facts.not.is.null').order('requested_at',{ascending:false}).limit(1).maybeSingle();
 if(jobs.error)throw jobs.error;
 const keys=[...new Set((await getIntegrationSecret('yandex_api_key_full')??'').split(/\r?\n/).map(k=>k.trim()).filter(Boolean))];
 if(keys.length!==1)throw Error('Missing key');
 async function api(path:string,body?:object){
  const res=await fetch('https://api.partner.market.yandex.ru'+path,{
   headers:{'Api-Key':keys[0],'Content-Type':'application/json'},method:body?'POST':'GET',
   body:body?JSON.stringify(body):undefined,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(35000)});
  if(!res.ok)throw Error('Яндекс Маркет · HTTP '+res.status);
  const data=await res.json();
  if(data.status==='ERROR')throw Error('Invalid response');
  return data;
 }
 async function cabinet(){
  const campaign=await getIntegrationSecret('yandex_campaign_id');
  if(!campaign||!/^\d+$/.test(campaign))throw Error('Missing campaign');
  const businessId=(await api('/v2/campaigns/'+campaign)).campaign?.business?.id;
  if(!businessId)throw Error('Missing business');
  return businessId;
 }
 const job=jobs.data;
 if(!job||(job.first_fact&&(job.first_fact as {v?:number}).v!==factVersion)||Date.now()-Date.parse(job.requested_at)>6*3600000){
  const businessId=await cabinet();
  const id=(await api('/v2/reports/united-orders/generate?format=FILE&language=RU',
    {businessId,dateFrom:from,dateTo:to})).result?.reportId;
  if(typeof id!=='string'||!id)throw Error('Missing report');
  const saved=await db.from('panda_ym_delivery_batches').insert({date_from:from,date_to:to,report_ref:id});
  if(saved.error)throw saved.error;
  return {waiting:true};
 }
 const done=await db.from('panda_ym_delivery_batches').select('report_ref').eq('report_ref',job.report_ref)
   .not('deliveries','is',null).maybeSingle();
 if(done.error)throw done.error;
 if(done.data)return {waiting:false,cached:true};
 const response=await api('/v2/reports/info/'+encodeURIComponent(job.report_ref));
 const status=response.result?.status;
 if(status==='PROCESSING'||status==='PENDING')return {waiting:true};
 if(status==='DONE'&&response.result?.subStatus==='NO_DATA')return {waiting:false,empty:true};
 if(status!=='DONE'||!response.result.file)throw Error('No orders report');
 const url=new URL(response.result.file);
 if(url.protocol!=='https:'||!/(^|\.)yandex\.(net|ru)$/.test(url.hostname))throw Error('Invalid host');
 const file=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(60000),redirect:'error'});
 if(!file.ok)throw Error('Яндекс Маркет · HTTP '+file.status);
 const bytes=Buffer.from(await file.arrayBuffer());
 if(bytes.length>40*1024*1024)throw Error('Oversize');
 const {result}=parseOrderRows(readFinanceWorkbook(bytes,'orders'));
 const {facts,programs,conflicts}=orderFacts(result,String(await cabinet()),from,to);
 if(!facts.length)return {waiting:false,empty:true};
 const deliveries=reportDeliveries(result).filter(l=>l.orderDate<=to&&(l.orderDate>=from||l.deliveryDate!>=from&&l.deliveryDate!<=to));
 if(!deliveries.length)return {waiting:false,empty:true};
 const first=facts.reduce((start,f)=>f.day<start?f.day:start,from);
 const priorFacts=await db.rpc('panda_ym_order_facts',{p_from:first,p_to:to});
 if(priorFacts.error)throw priorFacts.error;
 await checkReturns(facts,api,priorFacts.data as Fact[]);
 const schemes=await saveMissingPrograms(db,programs);
 const saved=await db.from('panda_ym_delivery_batches').update({deliveries,order_facts:facts})
  .eq('report_ref',job.report_ref).is('deliveries',null).select('report_ref').single();
 if(saved.error)throw saved.error;
 return {waiting:false,deliveries:deliveries.length,schemes,conflicts};
}
