import { finance,scopeFor } from "@/lib/workspace/policy";
import { reconcileInvoices } from "../../../../lib/wb/invoice-versions";
import { recoveryStart, earlierRecoveryEnd, financeDays } from "@/lib/server/november-finance-recovery";
import { exclusiveOperation } from "@/lib/server/operation-guard";
import {RECENT_KEY,HISTORY_KEY,advertisingWindowKey,chooseAdvertisingWindow,readSchedulerAdvertisingWindows,chooseSchedulerAdvertisingWindow,advertisingRouteRetryAt,batchSize,readAdvertisingCharges,inspectAdvertisingCharges,reconcileAdvertisingDay,reconcileAdvertisingBoundary,ledgerRetryTime,dueBillingDay,activityEvidence,classifyMissingStats,advertisingReconciliation,normalizeFlatStats,normalizeCampaignMetadata,inactiveAdvertisingIds,confirmedAdvertisingScope,preflightAdvertisingScope,advertisingBillingScope,advertisingPriorityIds,splitAdvertisingPending,focusedAdvertisingRetry} from '@/lib/wb/advertising-recovery.mjs';
import {dayMetrics,runHistoryBatches,selectHistoryWindow,unverifiedCampaigns,historyDates} from '@/lib/wb/advertising-history.mjs';
import { advertisingRequestInterval, restoreAdvertisingRetry, readyAdvertisingCampaigns, nextAdvertisingRetry, campaignRetryDelay, scheduledRetryBatch, primaryAdvertisingBatch, v8CampaignRetryDelay } from '@/lib/wb/advertising-retry.mjs';
import { decodeWbStatsResponse,safeStackFrames } from '@/infra/scheduler/diagnostics.mjs';
import { getIntegrationSecret } from "@/lib/integrations/secrets";
import {createHash} from 'node:crypto';
import {NextRequest,NextResponse} from 'next/server';
import {createClient} from '../../../../lib/supabase/server';
import {createAdminClient} from '../../../../lib/supabase/admin';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=180;

type Json=Record<string,unknown>;
const date=(value:Date)=>value.toISOString().slice(0,10);
const shift=(day:string,offset:number)=>date(new Date(Date.parse(day+'T00:00:00Z')+offset*86400000));
const num=(value:unknown)=>{const n=Number(value??0);return Number.isFinite(n)?n:0;};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const days=(from:string,to:string)=>Array.from({length:Math.round((Date.parse(to)-Date.parse(from))/86400000)+1},(_,i)=>shift(from,i));
const json=(body:object,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});

async function adminAccess(){
 const session=await createClient();const {data:{user}}=await session.auth.getUser();
 if(!user)throw Error('Требуется авторизация');
 const db=createAdminClient();const {data,error}=await db.from('work_role_access').select('system_role,category_marketplace,admin_level,is_blocked,permissions').eq('user_id',user.id).maybeSingle();
 if(error||!data||data.is_blocked||!finance(scopeFor(data), "wb", true))throw Error('Недостаточно прав для финансовой аналитики');
}

async function request(url:string,token:string,init?:RequestInit,mark204=false,timeout=45000){
 const response=await fetch(url,{...init,cache:'no-store',headers:{Authorization:token,...(init?.headers??{})},signal:AbortSignal.timeout(timeout)});
 if(response.status===204)return mark204?decodeWbStatsResponse(204,''):null;
 const text=await response.text();let body:unknown=null;try{body=text.trim()?JSON.parse(text):null;}catch{body={raw:text.slice(0,500)};}
 if(!response.ok){
  const err=new Error('WB HTTP '+response.status+' ('+new URL(url).pathname+'): '+text.slice(0,260)) as Error&{httpStatus?:number;retryAt?:string;providerPath?:string};
  err.httpStatus=response.status;
  const providerPath=new URL(url).pathname.replace(/(\/api\/v1\/paid_storage\/tasks\/)[^/]+\/(status|download)$/,'$1{taskId}/$2');
  err.providerPath=providerPath;
  if(response.status===429){const raw=response.headers.get("x-ratelimit-retry")??response.headers.get("retry-after");const remote=raw&&/^\d+$/.test(raw)?Date.now()+Number(raw)*1000:Date.parse(raw??"");err.retryAt=new Date(Math.max(Date.now()+60000,Number.isFinite(remote)&&remote<Date.now()+7*86400000?remote:0)).toISOString();}
  throw err;
 }
 return mark204?decodeWbStatsResponse(response.status,text):body;
}

async function upsertBatches(table:string,rows:Json[],onConflict:string){
 const db=createAdminClient();for(let i=0;i<rows.length;i+=300){const {error}=await db.from(table).upsert(rows.slice(i,i+300),{onConflict});if(error)throw error;}
}

async function syncOrders(from:string,to:string,changedFrom=from){
 const token=((await getIntegrationSecret("wb_read_token"))||process.env.WB_TEST_TOKEN||'').trim();if(!token)throw Error('Не найден WB_READ_TOKEN');
 const url=new URL('https://statistics-api.wildberries.ru/api/v1/supplier/orders');url.searchParams.set('dateFrom',changedFrom+'T00:00:00');url.searchParams.set('flag','0');
 const body=await request(url.toString(),token);if(!Array.isArray(body))throw Error('WB orders: неожиданный формат ответа');
 // flag=0 filters by change time, including late cancellations of older orders.
 const latest=new Map<string,Json>();
 for(const row of body as Json[]){
  const d=String(row?.date??row?.orderDate??'').slice(0,10);
  if(!row?.srid||!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d)))
   throw Error('WB: неполная строка заказа');
  if(d>to)continue;
  const id=String(row.srid),prior=latest.get(id);
  if(!prior||String(row.lastChangeDate??d)>=String(prior.lastChangeDate??prior.date))latest.set(id,row);
 }
 const selected=[...latest.values()];
 if(!selected.length)throw Error('WB: нет подтверждённых заказов за период');
 const rows=selected.map(row=>({srid:String(row.srid),order_date:String(row.date??row.orderDate),last_change_date:String(row.lastChangeDate??row.date??row.orderDate),nm_id:num(row.nmId),supplier_article:String(row.supplierArticle??''),barcode:String(row.barcode??''),warehouse_name:String(row.warehouseName??''),warehouse_type:String(row.warehouseType??''),is_cancel:Boolean(row.isCancel),cancel_date:row.cancelDate?String(row.cancelDate):null,income_id:num(row.incomeID),raw:row,synced_at:new Date().toISOString()}));
 await upsertBatches('wb_orders',rows,'srid');
 return {ok:true,rows:rows.length,received:body.length,complete:body.length<80000,warning:body.length>=80000?'Достигнут условный лимит 80 000 строк заказов':null};
}


async function executeAds(from:string,to:string,deadline:number,key:string,scheduled=false,seedKey?:string,preferV4=false,ledgerOnly=false,historyDays:string[]=[],repair?:number[]){
 const db=createAdminClient(),token=((await getIntegrationSecret("wb_promotion_token"))||'').trim();
 const save=async(stage:string,info:Json,http:number|null=null,nextAllowed=info.retryAt)=>{
  const updatedAt=new Date().toISOString();
  const q=await db.from('wb_sync_state').upsert({sync_key:key,stage,...(scheduled?{next_allowed_at:typeof nextAllowed==='string'?nextAllowed:updatedAt}:{}),last_message:JSON.stringify(info),last_http_status:http,updated_at:updatedAt},{onConflict:'sync_key'});if(q.error)throw q.error;};
 if(!token){if(!scheduled)await save('failed',{error:'Не найден WB_PROMOTION_TOKEN'});return {ok:false,error:'Не найден WB_PROMOTION_TOKEN'};}
 const readProgress=async(syncKey:string)=>{
  const row=await db.from('wb_sync_state').select('stage,last_message').eq('sync_key',syncKey).maybeSingle();
  if(row.error)throw row.error;
  return row.data;
 };
 const listingWait=(httpStatus:number,retryAt:string)=>({ok:true,status:'waiting',diagnostic_code:'WB_EMPTY_RESPONSE',provider_http_status:httpStatus,provider_path:'/adv/v1/promotion/count',report_from:from,report_to:to,retryAt});
 let scheduledState:Json={};
 if(scheduled){
  const own=await readProgress(key);
  if(own?.stage==='partial'){
   // Leave an unreadable current cursor intact for inspection.
   try{scheduledState=JSON.parse(own.last_message);}catch{return {ok:false,error:'Не удалось прочитать сохранённый прогресс рекламы WB'};}
   if(!scheduledState||scheduledState.from!==from||scheduledState.to!==to)return {ok:false,error:'Период сохранённого прогресса рекламы WB не совпадает с заданием'};
  }else if(!own&&seedKey&&[RECENT_KEY,HISTORY_KEY].includes(seedKey)){
   const legacy=await readProgress(seedKey);
   if(legacy?.stage==='partial'){
    let seed:Json|null=null;
    try{seed=JSON.parse(legacy.last_message);}catch{/* Read-only seed. Start a fresh scheduled cursor if it is unreadable. */}
    if(seed?.from===from&&seed.to===to&&Array.isArray(seed.ids)){
     scheduledState=seed;
     await save('partial',seed);
    }
   }
  }
  if(typeof scheduledState.listing_retry_at==='string'&&Date.parse(scheduledState.listing_retry_at)>Date.now())
   return listingWait(Number(scheduledState.listing_http_status),scheduledState.listing_retry_at);
 }
 const requestInterval=scheduled?advertisingRequestInterval(token):21000;
 let reservedUntil=0;
 try{
  const listingResponse=await request('https://advert-api.wildberries.ru/adv/v1/promotion/count',token,undefined,true) as ReturnType<typeof decodeWbStatsResponse>;
  const listing=listingResponse.body as {adverts?:Array<{status:number;advert_list?:Array<{advertId:number;changeTime?:string}>}>}|null;
  if(listingResponse.empty){
   const until=new Date(Date.now()+15*60000).toISOString();
   if(scheduled)await save('partial',{...scheduledState,from,to,listing_retry_at:until,listing_http_status:listingResponse.httpStatus},listingResponse.httpStatus,until);
   return listingWait(listingResponse.httpStatus,until);
  }
  if(listingResponse.invalid||!Array.isArray(listing?.adverts))return {ok:false,status:'invalid_response',diagnostic_code:'WB_INVALID_RESPONSE',provider_http_status:listingResponse.httpStatus,provider_path:'/adv/v1/promotion/count',report_from:from,report_to:to};
  const groups=listing.adverts,allIds=[...new Set(groups.flatMap(g=>(g.advert_list??[]).map(x=>Number(x.advertId))).filter(Boolean))];
  let ids=[...new Set(groups.filter(g=>[7,9,11].includes(Number(g.status))).flatMap(g=>(g.advert_list??[]).map(x=>Number(x.advertId))).filter(Boolean))].sort((a,b)=>a-b);
  if(!ids.length){if(!scheduled)await save('no_eligible',{from,to,campaigns_all:allIds.length,error:'Нет кампаний в статусах 7/9/11'});return {ok:false,error:'Нет доступных для fullstats кампаний со статусом 7/9/11',campaigns_all:allIds.length};}
  const eligible=new Set(ids);
  const manual=scheduled?null:await readProgress(key);
  let previous:{inactive?:number[];lifecycle_checked_at?:string;ledger_check?:Json;ledger_hints?:number[];ledger_retry?:number;last_progress_at?:string;from?:string;to?:string;ids?:number[];next?:number;deferred?:number[];retryAt?:string;window_retry_at?:string;retry_after_by_campaign?:Record<number,number>;quota_wait?:boolean;rows_saved?:number;empty_status?:number;empty_campaign_ids?:number[];limit_status?:number;attempts?:Record<number,number>;excluded?:number[];ledger?:ReturnType<typeof readAdvertisingCharges>;ledger_at?:string;stats?:Record<number,number>;missing_reason?:string;missing_absent?:number;missing_malformed?:number;stats_path?:string;versions?:Record<number,string>;recent_activity_ids?:number[];recent_activity_at?:string|null;background_next_at?:number}={};
  if(scheduled)previous=scheduledState;
  else try{previous=JSON.parse(manual?.last_message??'{}');}catch{}
  const continuing=previous.from===from&&previous.to===to&&Array.isArray(previous.ids)&&(scheduled||manual?.stage==='partial');
  let ledger=continuing?previous.ledger??null:null,ledgerAt=continuing?previous.ledger_at??null:null;
  let ledgerCheck:Json=continuing?previous.ledger_check??{}:{};
  let hints:number[]=continuing?previous.ledger_hints??[]:[];
  let ledgerRetry=continuing?previous.ledger_retry??0:0;
  let progressAt=continuing?previous.last_progress_at??null:null;
  const refreshAfter=preferV4&&from===to?50*60000:3600000;
  const needsLedger=repair?.length===0||!ledger||!ledgerAt||!(Date.now()-Date.parse(ledgerAt)<refreshAfter);
  if(needsLedger&&Date.now()>=(preferV4&&continuing?ledgerRetryTime(previous):ledgerRetry)){
   let http:number|null=null;
   const checkedAt=new Date().toISOString();
   let info:Json={reason:'BUDGET'};
   if(Date.now()<deadline-65000){
    try{
     // Independent account quota for the cost ledger. Keep the guard
     // durable across day switches and across scheduler restarts.
     const fetchLedger=async(start:string,finish=to)=>{
      const rateKey='wb_ad_ledger_rate';
      const guard=await db.from('wb_sync_state').select('next_allowed_at').eq('sync_key',rateKey).maybeSingle();
      if(guard.error)throw guard.error;
      const allowed=Date.parse(guard.data?.next_allowed_at??'');
      if(allowed>Date.now()){
       if(allowed-Date.now()>1800)throw Object.assign(Error('WB ledger cooldown'),{name:'LedgerWait',retryAt:new Date(allowed).toISOString()});
       await sleep(allowed-Date.now());
      }
      const reserve=async(until:string)=>{
       const slot=await db.from('wb_sync_state').upsert({sync_key:rateKey,next_allowed_at:until,updated_at:new Date().toISOString()},{onConflict:'sync_key'});
       if(slot.error)throw slot.error;
      };
      const interval=advertisingRequestInterval(token)>21000?3600000:1100;
      const end=Date.now()+interval;
      await reserve(new Date(end).toISOString());
      const u=new URL('https://advert-api.wildberries.ru/adv/v1/upd');
      u.searchParams.set('from',start);u.searchParams.set('to',finish);
      try{
       const reply=await request(u.toString(),token,undefined,true,12000) as ReturnType<typeof decodeWbStatsResponse>;
       if(!reply.invalid&&Array.isArray(reply.body)){
        const digest=createHash('sha256').update(JSON.stringify([start,finish,reply.body])).digest('hex');
        const archived=await db.from('wb_ad_ledger_exports').upsert({
         digest,date_from:start,date_to:finish,documents:reply.body
        },{onConflict:'digest',ignoreDuplicates:true});
        if(archived.error)throw Object.assign(Error('WB ledger archive write failed'),{archive:true});
       }
       return reply;
      }
      catch(e){
       const retry=Date.parse((e as {retryAt?:string}).retryAt??'');
       if(retry>end)await reserve(new Date(retry).toISOString());
       throw e;
      }
     };
     const received=await fetchLedger(from);
     http=received.httpStatus;
     if(http!==200||received.invalid||received.empty)info={reason:received.empty?'EMPTY_BODY':'INVALID_BODY'};
     else{
      const parsed=inspectAdvertisingCharges(received.body,from,to);
      info=parsed.diagnostic;
      hints=parsed.hints;
      if(parsed.ledger){ledger=parsed.ledger;ledgerAt=checkedAt;hints=[];}
      else if(preferV4&&from===to&&requestInterval<=21000&&Date.now()<deadline-66000&&
       parsed.diagnostic.accepted>0&&parsed.diagnostic.reasons.OUTSIDE_WINDOW===parsed.diagnostic.rejected){
       const wider=await fetchLedger(shift(from,-1));
       const matched=wider.httpStatus===200&&!wider.invalid&&!wider.empty
        ?reconcileAdvertisingDay(received.body,wider.body,from):null;
       let boundary=null;
       if(!matched&&wider.httpStatus===200&&!wider.invalid&&!wider.empty&&Date.now()<deadline-66000){
        const neighbor=shift(from,-1);
        const earlier=await fetchLedger(neighbor,neighbor);
        if(earlier.httpStatus===200&&!earlier.invalid&&!earlier.empty){
         boundary=reconcileAdvertisingBoundary(received.body,wider.body,earlier.body,from);
        }
       }
       const verified=matched??boundary;
       if(verified?.ledger){
        ledger=verified.ledger;ledgerAt=checkedAt;hints=[];info=verified.diagnostic;
       }else info=boundary?.diagnostic??{...info,reason:'DAY_MISMATCH',overlap_received:Array.isArray(wider.body)?wider.body.length:null};
      }
     }
    }catch(error){
     if((error as {archive?:boolean})?.archive)throw error;
     const reason=error as {httpStatus?:number;name?:string;retryAt?:string};
     http=reason.httpStatus??null;
     info={...info,reason:http?'HTTP':reason.name==='LedgerWait'?'BUDGET':reason.name==='TimeoutError'?'TIMEOUT':'NETWORK'};
     ledgerRetry=Date.parse(reason.retryAt??'')||0;
    }
   }
   if(ledgerAt!==checkedAt&&(info.reason==='DAY_MISMATCH'||Number(info.rejected)>0)){
    // A conflicting new statement invalidates older operational evidence.
    // Keep the last known campaign hints and all previously stored SKU rows.
    ledger=null;ledgerAt=null;
   }
   ledgerRetry=ledgerAt===checkedAt?0:Math.max(ledgerRetry,Date.now()+Math.max(requestInterval,10*60000));
   ledgerCheck={...info,http,at:checkedAt};
   if(ledgerAt===checkedAt&&info.reason==='MATCHED_BOUNDARY'&&previous.ledger_check?.reason!=='MATCHED_BOUNDARY')progressAt=checkedAt;
  }
  if(continuing)ids=[...new Set([...previous.ids!,...ids])];else if(ledger)ids.sort((a,b)=>Number(!!ledger?.charges[b])-Number(!!ledger?.charges[a])||a-b);
  let next=continuing?Math.max(0,Math.min(ids.length,Number(previous.next)||0)):0;
  let deferred=continuing&&Array.isArray(previous.deferred)?previous.deferred.filter(id=>ids.includes(id)):[];
  let excluded=continuing&&Array.isArray(previous.excluded)?previous.excluded.filter(id=>ids.includes(id)):[];
  let inactive=continuing&&Array.isArray(previous.inactive)?previous.inactive.filter(id=>excluded.includes(id)):[];
  let lifecycleChecked=previous.lifecycle_checked_at;
  if(!ledgerOnly&&inactive.length){
   // Revalidate provisional exclusions on each visit, including publication.
   const reopen=new Set(inactive);
   excluded=excluded.filter(id=>!reopen.has(id));
   deferred=[...new Set([...deferred,...inactive])];
   inactive=[];
  }
  // New billing evidence invalidates an earlier exclusion.
  if(ledger||hints.length){const disputed=excluded.filter(id=>ledger?.charges[id]?.events||hints.includes(id));deferred=[...new Set([...deferred,...disputed])];excluded=excluded.filter(id=>!disputed.includes(id));}
  if(preferV4&&scheduledState.sparse_reports){
   // A delayed charge, a newer SKU row or an expired check must reopen
   // the ID before a partial checkpoint can become a daily snapshot.
   const proofs=scheduledState.sparse_reports as Record<string,{at:string;day:string}>;
   const stale=excluded.filter(id=>proofs[id]&&(proofs[id].day!==from||
     !(Date.parse(proofs[id].at)>Date.now()-24*3600000)));
   deferred=[...new Set([...deferred,...stale])];
   excluded=excluded.filter(id=>!stale.includes(id));
   scheduledState.sparse_reports=Object.fromEntries(excluded.filter(id=>proofs[id]).map(id=>[id,proofs[id]]));
  }
  const stats:Record<number,number>=continuing&&previous.stats&&typeof previous.stats==='object'?previous.stats:{};
  // A new charge can arrive after an earlier explicit zero. Re-open only
  // that campaign, even if the old cursor had already moved past it.
  if(preferV4&&from===to&&ledger){
   for(const [key,c] of Object.entries(ledger.charges)){
    const id=Number(key);
    if(c.amount>0&&ids.includes(id)&&ids.indexOf(id)<next&&!(stats[id]>0)&&!deferred.includes(id))
     deferred.push(id);
   }
  }
  const reviewIds=new Set((repair??[]).filter(id=>eligible.has(id)&&ledger?.charges[id]?.events));
  if(reviewIds.size){
   deferred=[...new Set([...reviewIds,...deferred])];
   excluded=excluded.filter(id=>!reviewIds.has(id));
  }
  // Dated or tentative activity can prioritize work. Only a complete
  // fresh ledger permits lifecycle exclusions or daily acceptance.
  const ledgerFresh=Boolean(ledger&&ledgerAt&&Date.now()-Date.parse(ledgerAt)<=3600000);
  const focus=preferV4&&(repair!==undefined||ids.some(id=>(previous.attempts?.[id]??0)>=3)||groups.some(g=>[7,11].includes(Number(g.status))&&(g.advert_list?.length??0)>0)||!ledgerFresh);
  let recentIds:number[]=continuing&&Array.isArray(previous.recent_activity_ids)?previous.recent_activity_ids.filter(id=>Number.isSafeInteger(id)&&id>0):[];
  let recentAt=continuing?previous.recent_activity_at??null:null;
  if(focus&&(!recentAt||Date.now()-Date.parse(recentAt)>6*3600000)&&Date.now()<deadline-65000){
   // Positive recent statistics are useful even when billing occurred on
   // another date. This is a bounded hint, never a proof of inactivity.
   try{
    const observed=new Set(recentIds);
    for(let offset=0;offset<4000&&Date.now()<deadline-65000;offset+=1000){
     const rows=await db.from('wb_finance_ad_daily').select('campaign_id,spend,views,clicks,orders')
      .gte('snapshot_day',shift(from,-21)).lte('snapshot_day',to)
      .order('snapshot_day',{ascending:false}).order('campaign_id').order('nm_id').range(offset,offset+999);
     if(rows.error)throw rows.error;
     for(const r of rows.data??[])if([r.spend,r.views,r.clicks,r.orders].some(v=>Number(v)>0))observed.add(Number(r.campaign_id));
     if((rows.data?.length??0)<1000)break;
    }
    recentIds=[...observed].filter(id=>Number.isSafeInteger(id)&&id>0);recentAt=new Date().toISOString();
   }catch{/* The absence of this hint cannot exclude a campaign. */}
  }
  const priorityIds=advertisingPriorityIds(groups,ledger,[...recentIds,...hints],from);
  const attempts=continuing&&previous.attempts&&typeof previous.attempts==='object'?previous.attempts:{};
  // Try both endpoints on fresh IDs without a ledger. Keep repeated misses
  // in the durable background queue, including inactive campaigns.
  const urgent=(id:number)=>!!ledger?.charges[id]?.events||hints.includes(id);
  function refreshPriority(id:number){
   if(!ledgerFresh&&(attempts[id]??0)<2)priorityIds.add(id);
   if((attempts[id]??0)>=3&&!urgent(id))priorityIds.delete(id);
  }
  if(preferV4)ids.forEach(refreshPriority);
  let backgroundNext=focus&&continuing&&Number.isFinite(previous.background_next_at)?Number(previous.background_next_at):0;
  // Normalize both the unprocessed suffix and the old deferred IDs into
  // one durable queue, preserving all previously confirmed rows.
  if(focus){
   const pending=splitAdvertisingPending(ids,next,deferred,excluded,priorityIds);
   deferred=[...pending.priority,...pending.background];next=ids.length;
  }
  const pendingScope=()=>splitAdvertisingPending(ids,next,deferred,excluded,priorityIds);
  const priorityFacts=()=>{
   const p=pendingScope(),billing=ledgerFresh?advertisingBillingScope(ledger,stats,ids,deferred,excluded,next):null;
   return {ledger_check:ledgerCheck,last_progress_at:progressAt,priority_campaigns:ids.filter(id=>(!focus||priorityIds.has(id))&&!excluded.includes(id)).length,
    priority_pending:p.priority.length+(focus?0:p.background.length),background_pending:focus?p.background.length:0,
    billing_ledger_verified:billing!==null,billed_campaigns:billing?.charged_campaigns??null,
    billed_confirmed:billing?.charged_confirmed??null,billed_pending:billing?.charged_pending??null};
  };
   const versions:Record<number,string>=continuing&&previous.versions&&typeof previous.versions==='object'?previous.versions:{};
   type Meta=ReturnType<typeof normalizeCampaignMetadata>[number];
   const metaKey=preferV4?'wb_ad_campaign_metadata_v2_'+createHash('sha256').update(token).digest('hex').slice(0,16):'';
   let metaState:{checkedAt?:string;entries?:Record<number,{at:number;value:Meta}>;attempted?:Record<number,number>;retryAt?:string}={};
   if(preferV4){try{const row=await readProgress(metaKey);metaState=JSON.parse(row?.last_message??'{}')??{};}catch{}}
   const metadata=async(batch:number[],timeout:number)=>{
    if(!preferV4){
     const u=new URL('https://advert-api.wildberries.ru/api/advert/v3/adverts');u.searchParams.set('advertIds',batch.join(','));
     const meta=await request(u.toString(),token,undefined,true,timeout) as ReturnType<typeof decodeWbStatsResponse>;
     return (meta.body as Json|null)?.adverts;
    }
    const now=Date.now(),entries=metaState.entries??={},valid=(id:number)=>entries[id]&&now-entries[id].at<6*3600000;
    const attempted=metaState.attempted??={};
    const pending=batch.filter(id=>!valid(id)&&!(attempted[id]>now-30*60000));
    if(pending.length&&!(Date.parse(metaState.retryAt??'')>now)){
     for(const id of pending)attempted[id]=now;
     try{
      const u=new URL('https://advert-api.wildberries.ru/api/advert/v3/adverts');u.searchParams.set('advertIds',pending.join(','));
      const raw=await request(u.toString(),token,undefined,true,timeout) as ReturnType<typeof decodeWbStatsResponse>;
      for(const row of normalizeCampaignMetadata(raw.body,pending,3))entries[row.advertId]={at:now,value:row};
      const missing=pending.filter(id=>!valid(id));
      if(missing.length&&Date.now()<deadline-59000&&Date.now()<Date.parse('2027-01-10T00:00:00+03:00')){
       const old=new URL('https://advert-api.wildberries.ru/api/advert/v2/adverts');old.searchParams.set('ids',missing.join(','));
       await sleep(250);
       const fallback=await request(old.toString(),token,undefined,true,timeout) as ReturnType<typeof decodeWbStatsResponse>;
       for(const row of normalizeCampaignMetadata(fallback.body,missing,2))entries[row.advertId]={at:now,value:row};
      }
     }catch(err){
      const x=err as {httpStatus?:number;retryAt?:string};
      if(x.httpStatus===429)metaState.retryAt=x.retryAt;
     }
     metaState.entries=Object.fromEntries(Object.entries(entries).filter(([,v])=>now-v.at<24*3600000).slice(-6000));
     metaState.attempted=Object.fromEntries(Object.entries(attempted).filter(([,at])=>now-at<6*3600000).slice(-6000));
     metaState.checkedAt=new Date(now).toISOString();
     const stored=await db.from('wb_sync_state').upsert({sync_key:metaKey,last_message:JSON.stringify(metaState),updated_at:metaState.checkedAt},{onConflict:'sync_key'});
     if(stored.error)throw stored.error;
    }
    return batch.filter(valid).map(id=>entries[id].value);
   };
  let missingReason=continuing?previous.missing_reason??null:null,missingAbsent=continuing?previous.missing_absent??null:null,missingMalformed=continuing?previous.missing_malformed??null:null;
  const restoredRetry=restoreAdvertisingRetry(scheduled&&continuing?previous:null,deferred,Date.now());
  const retryAfter=restoredRetry.byCampaign;
  let retryAt:string|undefined=scheduled?restoredRetry.windowRetryAt:continuing?previous.retryAt:undefined;
  let emptyStatus=continuing?previous.empty_status:undefined;
  let lastEmptyIds=continuing&&Array.isArray(previous.empty_campaign_ids)?previous.empty_campaign_ids:[];
  let limitStatus=continuing?previous.limit_status:undefined;
  let waitingForQuota=Boolean(retryAt&&(previous.quota_wait||limitStatus===429));
  let statsPath=scheduled&&previous.stats_path==='/api/advert/v4/fullstats'?previous.stats_path:'/adv/v3/fullstats';
  const quotaDiagnostic=()=>({diagnostic_code:'RATE_LIMIT',provider_http_status:limitStatus===429?429:null,provider_path:statsPath,...(preferV4?{...priorityFacts(),report_from:from,report_to:to}:{} )});
  const diagnostic=()=>({diagnostic_code:missingReason==='BILLED_CAMPAIGN_UNMAPPED'&&preferV4?'REPORT_RECONCILIATION':missingReason==='INVALID_V4'?'WB_INVALID_RESPONSE':'WB_EMPTY_RESPONSE',provider_http_status:emptyStatus??null,provider_path:statsPath,report_from:from,report_to:to,campaign_ids:lastEmptyIds.filter(id=>deferred.includes(id)).slice(0,50),unconfirmed:deferred.length,
    ...(preferV4?{missing_reason:missingReason,confirmed_campaigns:confirmedAdvertisingScope(ids,deferred,excluded,next,stats).confirmed,excluded_campaigns:excluded.length,rows_saved:recordsSaved,...priorityFacts()}:{} )});
  let pages=0,metadataChecked=false,recordsSaved=continuing?Number(previous.rows_saved)||0:0;
  const nextAttempt=()=>retryAt??(focus?focusedAdvertisingRetry(pendingScope(),retryAfter,backgroundNext,Date.now()):scheduled&&next>=ids.length?nextAdvertisingRetry(deferred,retryAfter,Date.now()):undefined);
  const checkpoint=()=>save('partial',{from,to,ids,next,deferred,attempts,
   ...(preferV4?{priority_ids:[...priorityIds],billing_review_at:repair!==undefined?new Date().toISOString():scheduledState.billing_review_at,history_checked_at:new Date().toISOString(),history_batch:scheduledState.history_batch,period_probes:scheduledState.period_probes,sparse_reports:scheduledState.sparse_reports}:{}),ledger_check:ledgerCheck,ledger_hints:hints,ledger_retry:ledgerRetry,last_progress_at:progressAt,retryAt:nextAttempt()??null,
   ...(scheduled?{window_retry_at:retryAt??null,retry_after_by_campaign:retryAfter,quota_wait:waitingForQuota}:{}),
   empty_status:emptyStatus??null,empty_campaign_ids:lastEmptyIds,excluded,inactive,lifecycle_checked_at:lifecycleChecked,ledger,ledger_at:ledgerAt,stats,...(scheduled?{stats_path:statsPath,versions,scope:confirmedAdvertisingScope(ids,deferred,excluded,next,stats),billing_scope:advertisingBillingScope(ledger,stats,ids,deferred,excluded,next),...(preferV4?{priority_scope:priorityFacts(),recent_activity_ids:recentIds,recent_activity_at:recentAt,background_next_at:backgroundNext}:{})}:{}),missing_reason:missingReason,missing_absent:missingAbsent,missing_malformed:missingMalformed,reconciliation:advertisingReconciliation(ledger,stats,ids,excluded),limit_status:limitStatus??null,campaigns_all:allIds.length,rows_saved:recordsSaved});
  const recordBatch=(batch:number[],missing:number[],delay:number,retrying:boolean)=>{
   if(retrying){
    const selected=new Set(batch);
    deferred=deferred.filter(id=>!selected.has(id));
   }else next+=batch.length;
   deferred=[...new Set([...deferred,...missing])];
   for(const id of missing){
    attempts[id]=(attempts[id]??0)+1;
    if(preferV4)refreshPriority(id);
    if(scheduled){
     const backoff=preferV4?v8CampaignRetryDelay(attempts[id],versions[id]):campaignRetryDelay(attempts[id],delay);
     retryAfter[id]=Date.now()+(preferV4&&!urgent(id)&&attempts[id]>=5?6*3600000:backoff);
    }
   }
   if(batch.length>missing.length)progressAt=new Date().toISOString();
   pages++;
  };
  if(ledgerOnly){
   // Keep all per-campaign cooldowns; the follow-up never issues fullstats.
   await checkpoint();
   return {ok:true,status:'waiting',...priorityFacts()};
  }
  // Classify the entire unresolved scope before spending fullstats slots.
  // Read terminal timestamps even for IDs whose statistics are cooling down.
  // The metadata endpoint has its own quota; only use this scan on fast tokens.
  if(preferV4&&requestInterval<=21000&&ledger&&ledgerAt&&Date.now()-Date.parse(ledgerAt)<=3600000){
   const skip=new Set(excluded);
   const candidates=[...new Set([...ids.slice(next),...deferred])].filter(id=>!skip.has(id)&&!Object.hasOwn(stats,id));
   const cached=Object.values(metaState.entries??{}).filter(x=>Date.now()-x.at<6*3600000).map(x=>x.value);
   const apply=(meta:unknown)=>{
    if(!Array.isArray(meta))return;
    const classified=preflightAdvertisingScope(ids,next,deferred,excluded,stats,meta,ledger,from,to);
    excluded=classified.excluded;deferred=classified.deferred;
    for(const id of classified.newlyExcluded){delete retryAfter[id];delete attempts[id];}
   };
   apply(cached);
   const remaining=candidates.filter(id=>!(metaState.entries?.[id]&&Date.now()-metaState.entries[id].at<6*3600000)&&!((metaState.attempted?.[id]??0)>Date.now()-30*60000));
   for(let i=0;i<remaining.length&&i<600;i+=50){
    if(Date.now()>deadline-70000||Date.parse(metaState.retryAt??'')>Date.now())break;
    try{if(i)await sleep(250);apply(await metadata(remaining.slice(i,i+50),6000));}
    catch{/* Unknown metadata is not evidence of inactivity. */}
   }
   if(from===to&&focus&&ledgerFresh){
    const protectedIds=new Set(hints);
    const details=Object.values(metaState.entries??{}).filter(x=>Date.now()-x.at<6*3600000).map(x=>x.value);
    const possible:number[]=inactiveAdvertisingIds(deferred.filter(id=>!Object.hasOwn(stats,id)),groups,details,from,ledger,protectedIds);
    if(possible.length){
     // Even a zero-spend row can contain an attributed order.
     for(let offset=0;;offset+=1000){
      const page=await db.from('wb_finance_ad_daily').select('campaign_id').gte('snapshot_day',from).lte('snapshot_day',to)
       .order('campaign_id').order('nm_id').range(offset,offset+999);
      if(page.error)throw page.error;
      for(const row of page.data??[])protectedIds.add(Number(row.campaign_id));
      if((page.data?.length??0)<1000)break;
     }
     inactive=possible.filter(id=>!protectedIds.has(id));
     const skipInactive=new Set(inactive);
     excluded.push(...inactive);
     deferred=deferred.filter(id=>!skipInactive.has(id));
    }
   }
   // Preserve the processed prefix. Prioritize billing among the remaining
   // unprocessed campaigns without resetting the existing checkpoint.
   ids=[...ids.slice(0,next),...ids.slice(next).sort((a,b)=>Number(!!ledger?.charges[b]?.events)-Number(!!ledger?.charges[a]?.events)||a-b)];
  }
  if(preferV4&&from===to)lifecycleChecked=new Date().toISOString();
  await checkpoint();
  if(historyDays.length && missingReason!=='SKU_RECONCILIATION' && (next<ids.length||deferred.length) && Date.now()<deadline-55000){
   const cached=Object.values(metaState.entries??{}).filter(x=>Date.now()-x.at<6*3600000).map(x=>x.value);
   const batchResult=await runHistoryBatches({db,days:historyDays,eligible,metadata:cached,
    interval:requestInterval,deadline,sleep,clock:()=>Date.now(),
    fetchStats:async({version,ids:batch,from:start,to:end}:{version:string;ids:number[];from:string;to:string})=>{
     const flat=version==="v4";
     const url=new URL("https://advert-api.wildberries.ru"+(flat?"/api/advert/v4/fullstats":"/adv/v3/fullstats"));
     url.searchParams.set(flat?"advertIds":"ids",batch.join(","));
     url.searchParams.set("beginDate",start);url.searchParams.set("endDate",end);
     reservedUntil=Date.now()+requestInterval;
     return await request(url.toString(),token,undefined,true);
    }});
   if(batchResult)return batchResult;
  }
  if((next<ids.length||deferred.length)&&retryAt&&Date.parse(retryAt)>Date.now())
   return {ok:true,status:'waiting',...(waitingForQuota?quotaDiagnostic():diagnostic()),retryAt,processed:next,total:ids.length,unconfirmed:deferred.length};
  retryAt=undefined;limitStatus=undefined;waitingForQuota=false;
  for(;next<ids.length||deferred.length;){
   if(Date.now()>deadline-53000)break;
   if(!scheduled&&pages)await sleep(21000);
   if(Date.now()>deadline-47000)break;
   const retrying=next>=ids.length;
   if(!scheduled&&retrying&&pages)break;
   let ready:number[]=retrying?readyAdvertisingCampaigns(deferred,retryAfter,Date.now()):[];
   if(retrying&&!ready.length)break;
   if(retrying&&!metadataChecked&&ledger&&ledgerAt&&Date.now()-Date.parse(ledgerAt)<=3600000&&Date.now()<deadline-65000){
    metadataChecked=true;
    const candidates=ready.slice(0,50);
    try{
     const evidence=activityEvidence(candidates,await metadata(candidates,12000),ledger,from,to);
     if(evidence.outside.length){
      const outside=new Set(evidence.outside);
      excluded=[...new Set([...excluded,...outside])];
      deferred=deferred.filter(id=>!outside.has(id));
      ready=ready.filter(id=>!outside.has(id));
      for(const id of evidence.outside){delete stats[id];delete retryAfter[id];}
      await checkpoint();
      if(!ready.length)break;
     }
    }catch{/* No exclusion without positive lifecycle evidence. */}
   }
   if(Date.now()>deadline-47000)break;
   if(repair!==undefined){
    // Only retry disputed billing IDs in this pass, preserving other cooldowns.
    ready=ready.filter(id=>reviewIds.has(id));
    if(!ready.length)break;
   }
   let backgroundBatch=false;
   if(focus){
    const p=pendingScope(),urgent=new Set(p.priority);
    const priorityReady=ready.filter(id=>urgent.has(id));
    if(priorityReady.length)ready=priorityReady;
    else{
     if(backgroundNext>Date.now())break;
     backgroundBatch=true;
    }
    if(!ready.length)break;
   }
   const selection=preferV4?(retrying?primaryAdvertisingBatch(ready,attempts,ledger?.charges,versions,backgroundBatch):{batch:ids.slice(next,next+50),v4:true}):scheduled&&retrying?scheduledRetryBatch(ready,attempts,ledger?.charges):
    {batch:retrying?ready.slice(0,batchSize(ready,attempts,true)):ids.slice(next,next+50),v4:false};
   const selectedBatch=selection.batch;
   let batch=preferV4?selectedBatch.filter(id=>!excluded.includes(id)):selectedBatch;
   // Use positive lifecycle evidence before consuming the fullstats slot.
   // Missing metadata or absence of charges alone never excludes an ID.
   if(batch.length&&scheduled&&!retrying&&ledger&&Date.now()<deadline-65000){
    try{
     const outside=activityEvidence(batch,await metadata(batch,6000),ledger,from,to).outside;
     if(outside.length){
      const skip=new Set(outside);excluded=[...new Set([...excluded,...outside])];
      batch=batch.filter(id=>!skip.has(id));await checkpoint();
     }
    }catch{/* No exclusion without a confirmed lifecycle. */}
   }
   if(!batch.length){recordBatch(selectedBatch,[],0,retrying);await checkpoint();continue;}
   statsPath=selection.v4?'/api/advert/v4/fullstats':'/adv/v3/fullstats';
   const url=new URL('https://advert-api.wildberries.ru'+statsPath);
   url.searchParams.set(selection.v4?'advertIds':'ids',batch.join(','));url.searchParams.set('beginDate',from);url.searchParams.set('endDate',to);
   // Persist the account-wide fullstats interval across lanes and requests.
   const guard=await db.from('wb_sync_state').select('next_allowed_at,last_http_status').eq('sync_key','wb_ad_fullstats_rate').maybeSingle();if(guard.error)throw guard.error;
   const allowedAt=Date.parse(guard.data?.next_allowed_at??'');
   if(allowedAt>Date.now()){
    if(allowedAt>deadline-47000){
     if(!scheduled||(guard.data?.last_http_status!==429&&allowedAt-Date.now()<=21000))break;
     retryAt=new Date(allowedAt).toISOString();
     waitingForQuota=true;
     limitStatus=guard.data?.last_http_status===429?429:undefined;
     await checkpoint();
     return {ok:true,status:'cooldown',...quotaDiagnostic(),retryAt,processed:next,total:ids.length,unconfirmed:deferred.length};
    }
    await sleep(allowedAt-Date.now());
   }
   if(Date.now()>deadline-47000)break;
   reservedUntil=Date.now()+requestInterval;
   const reserved=await db.from('wb_sync_state').upsert({sync_key:'wb_ad_fullstats_rate',next_allowed_at:new Date(reservedUntil).toISOString(),last_http_status:null,updated_at:new Date().toISOString()},{onConflict:'sync_key'});if(reserved.error)throw reserved.error;
   if(backgroundBatch)backgroundNext=Date.now()+(preferV4&&from===to?requestInterval:15*60000);
   if(preferV4)for(const id of batch)versions[id]=selection.v4?"v4":"v3";
   let received:ReturnType<typeof decodeWbStatsResponse>;
   try{received=await request(url.toString(),token,undefined,true) as ReturnType<typeof decodeWbStatsResponse>;}
   catch(e){
    const status=(e as {httpStatus?:number}).httpStatus;
    // A rollout/schema rejection is not evidence that the campaign has
    // no data. Return this batch to v3 on its next eligible attempt.
    // Authentication and rate limits continue through the shared guard.
    if(!selection.v4||![400,404,405,422,501].includes(status??0))throw e;
    missingReason='INVALID_V4';missingAbsent=0;missingMalformed=batch.length;
    emptyStatus=status;lastEmptyIds=batch.slice(0,50);
    recordBatch(selectedBatch,batch,3600000,retrying);await checkpoint();continue;
   }
   const raw=received.body;
   if(received.empty){
    missingReason='EMPTY_BODY';missingAbsent=batch.length;missingMalformed=0;
    emptyStatus=received.httpStatus;lastEmptyIds=batch.slice(0,50);
    recordBatch(selectedBatch,batch,3600000,retrying);
    if(!scheduled&&next>=ids.length)retryAt=new Date(Date.now()+3600000).toISOString();
    await checkpoint();
    if(!scheduled&&next>=ids.length)break;
    continue;
   }
   let response:unknown;
   if(selection.v4){
    try{if(received.invalid)throw Error("Invalid JSON");response=normalizeFlatStats(raw,batch,from,to);}
    catch{
     // Invalid v4 never replaces verified metrics. Return these IDs to the
     // recovery lane so the next attempt can use v3.
     missingReason='INVALID_V4';missingAbsent=0;missingMalformed=batch.length;
     emptyStatus=received.httpStatus;lastEmptyIds=batch.slice(0,50);
     recordBatch(selectedBatch,batch,3600000,retrying);await checkpoint();continue;
    }
   }else response=Array.isArray(raw)?raw:raw&&typeof raw==='object'?
    Array.isArray((raw as Json).data)?(raw as Json).data:
    Array.isArray((raw as Json).stats)?(raw as Json).stats:
    Array.isArray((raw as Json).items)?(raw as Json).items:null:null;
   if(received.invalid||!Array.isArray(response)){
    return {ok:false,status:'invalid_response',diagnostic_code:'WB_INVALID_RESPONSE',provider_http_status:received.httpStatus,provider_path:statsPath,report_from:from,report_to:to,campaign_ids:batch.slice(0,50),error:'WB fullstats: ответ не является массивом статистики'};
   }
   const evidence=classifyMissingStats(batch,response,false),missing=evidence.missing;const missingSet=new Set(missing);
   if(preferV4&&from===to){
    for(const id of batch){
     if(missingSet.has(id))continue;
     const entries=response.filter(x=>x?.advertId===id);
     if(entries.length!==1||!dayMetrics(entries[0],from,selection.v4,Number(ledger?.charges[id]?.amount)>0)){
      missing.push(id);missingSet.add(id);
     }
    }
   }
   if(missing.length){missingReason=evidence.reason;missingAbsent=evidence.absent;missingMalformed=evidence.malformed;}
   if(missing.length){emptyStatus=received.httpStatus;lastEmptyIds=missing;}
   const grouped=new Map<string,{snapshot_day:string;campaign_id:number;nm_id:number;spend:number;views:number;clicks:number;orders:number;sum_price:number;payload:Json;captured_at:string}>();
   for(const campaign of response as Json[]){
    const campaign_id=num(campaign.advertId);if(!batch.includes(campaign_id)||missingSet.has(campaign_id))continue;
    for(const day of Array.isArray(campaign.days)?campaign.days as Json[]:[]){
     const d=String(day.date??'').slice(0,10);if(d<from||d>to)continue;
     for(const app of Array.isArray(day.apps)?day.apps as Json[]:[])
      for(const item of Array.isArray(app.nms)?app.nms as Json[]:[]){
       const nm_id=num(item.nmId);if(!nm_id)continue;
       const k=d+'|'+campaign_id+'|'+nm_id,p=grouped.get(k);
       grouped.set(k,{snapshot_day:d,campaign_id,nm_id,
        spend:(p?.spend??0)+num(item.sum),views:(p?.views??0)+num(item.views),
        clicks:(p?.clicks??0)+num(item.clicks),orders:(p?.orders??0)+num(item.orders),
        sum_price:(p?.sum_price??0)+num(item.sum_price),
        payload:{atbs:num(p?.payload.atbs)+num(item.atbs),shks:num(p?.payload.shks)+num(item.shks),source:selection.v4?'fullstats_v4':'fullstats'},
        captured_at:new Date().toISOString()});
      }
    }
   }
   // Persist each successful batch; retries only replace the same campaign IDs.
   // Never erase historical SKU advertising rows before successful replacement.
   await upsertBatches('wb_finance_ad_daily',[...grouped.values()],'snapshot_day,campaign_id,nm_id');
   recordBatch(selectedBatch,missing,15*60000,retrying);
   for(const id of batch)if(!missingSet.has(id)){delete attempts[id];delete retryAfter[id];delete versions[id];const returned=response.find(x=>Number(x?.advertId)===id);if(returned&&typeof returned.sum==='number'&&Number.isFinite(returned.sum))stats[id]=returned.sum;else delete stats[id];}
   recordsSaved+=grouped.size;
   await checkpoint();
  }
  if(next<ids.length)return {ok:true,status:'partial',...(deferred.length?diagnostic():{}),processed:next,total:ids.length,rows_saved:recordsSaved,...(preferV4?{retryAt:new Date(Date.now()+60000).toISOString(),...priorityFacts()}:{}),warning:'Продолжите загрузку рекламы той же кнопкой'};
  if(deferred.length){
   if(!scheduled)retryAt??=new Date(Date.now()+15*60000).toISOString();
   await checkpoint();
   return {ok:true,status:'waiting',...diagnostic(),retryAt:nextAttempt()??(preferV4?new Date(Date.now()+60000).toISOString():undefined),processed:next,total:ids.length,unconfirmed:deferred.length};
  }
  if(preferV4&&!ledgerFresh&&(hints.length||Number(ledgerCheck.rejected)>0||excluded.length)){
   missingReason='BILLED_CAMPAIGN_UNMAPPED';
   retryAt=new Date(Math.max(Date.now()+60000,ledgerRetry)).toISOString();
   await checkpoint();
   return {ok:true,status:'waiting',...diagnostic(),retryAt,processed:next,total:ids.length};
  }
  const reconciliation=advertisingReconciliation(ledger,stats,ids,excluded);
  // Billing can reveal campaigns not supported by fullstats statuses. Preserve
  // the partial snapshot rather than claiming the whole period is complete.
  if(reconciliation?.charged_unmapped){missingReason='BILLED_CAMPAIGN_UNMAPPED';retryAt=new Date(Date.now()+3600000).toISOString();await checkpoint();return {ok:true,status:'waiting',...diagnostic(),retryAt,processed:next,total:ids.length,unconfirmed:reconciliation.charged_unmapped};}
  const totals=new Map<number,number>(),counter=new Map<string,number>();
  for(let offset=0;;offset+=1000){
   const r=await db.from('wb_finance_ad_daily').select('snapshot_day,campaign_id,spend').gte('snapshot_day',from).lte('snapshot_day',to)
    .order('snapshot_day').order('campaign_id').order('nm_id').range(offset,offset+999);
   if(r.error)throw r.error;
   for(const v of r.data??[]){
    counter.set(v.snapshot_day,(counter.get(v.snapshot_day)??0)+1);
    totals.set(Number(v.campaign_id),(totals.get(Number(v.campaign_id))??0)+Number(v.spend));
   }
   if((r.data?.length??0)<1000)break;
  }
  if(preferV4&&from===to){
   const bad=unverifiedCampaigns(ids,excluded,ledger,stats,totals);
   const unmapped=[...totals.keys()].some(id=>!ids.includes(id));
   if(bad.length||!ledgerFresh||unmapped){
    const disputed=new Set<number>(bad);
    excluded=excluded.filter(id=>!disputed.has(id));
    deferred=[...disputed];
    for(const id of deferred){delete stats[id];priorityIds.add(id);}
    missingReason=bad.length?'SKU_RECONCILIATION':'BILLED_CAMPAIGN_UNMAPPED';
    retryAt=new Date(Math.max(Date.now()+60000,ledgerRetry)).toISOString();
    await checkpoint();
    return {ok:true,status:'waiting',...diagnostic(),retryAt,processed:next,total:ids.length};
   }
  }
  await upsertBatches('wb_finance_ad_snapshots',days(from,to).map(snapshot_day=>({snapshot_day,row_count:counter.get(snapshot_day)??0,captured_at:new Date().toISOString()})),'snapshot_day');
  // Versioning is independent of the primary ledger. A later report read
  // can also materialize the identical version if this secondary write fails.
  try{await reconcileInvoices(db,from,to)}
  catch{console.warn("WB: не удалось сохранить пересчёт распределения за период",from,to)}
  await save('complete',{from,to,ids,next,excluded,inactive,history_batch:scheduledState.history_batch,period_probes:scheduledState.period_probes,sparse_reports:scheduledState.sparse_reports,ledger,ledger_at:ledgerAt,ledger_check:ledgerCheck,last_progress_at:progressAt,stats,reconciliation,campaigns_all:allIds.length,rows_saved:recordsSaved,...(preferV4?{scope:confirmedAdvertisingScope(ids,[],excluded,next,stats),billing_scope:advertisingBillingScope(ledger,stats,ids,[],excluded,next),priority_scope:priorityFacts()}:{} )});
  return {ok:true,status:'complete',campaigns:ids.length,records_saved:recordsSaved,coverage:from+' — '+to,...(preferV4?priorityFacts():{})};
 }catch(e){
  const error=e instanceof Error?e.message:String(e),r=await db.from('wb_sync_state').select('last_message').eq('sync_key',key).maybeSingle();
  let state:Json={from,to};try{const old=JSON.parse(r.data?.last_message??'{}');if(old.from===from&&old.to===to)state={...old,from,to};}catch{}
  const typed=e as {httpStatus?:number;retryAt?:string};
  if(typed.httpStatus===429&&typed.retryAt){
   const guard=await db.from('wb_sync_state').select('next_allowed_at').eq('sync_key','wb_ad_fullstats_rate').maybeSingle();
   if(guard.error)throw guard.error;
   const until=Math.max(reservedUntil,Date.parse(guard.data?.next_allowed_at??'')||0,Date.parse(typed.retryAt));
   typed.retryAt=new Date(until).toISOString();
   const reserved=await db.from('wb_sync_state').upsert({sync_key:'wb_ad_fullstats_rate',next_allowed_at:typed.retryAt,last_http_status:429,updated_at:new Date().toISOString()},{onConflict:'sync_key'});
   if(reserved.error)throw reserved.error;
  }
  await save('partial',{...state,last_error:error,limit_status:typed.httpStatus??null,retryAt:typed.retryAt??null,failed_at:new Date().toISOString()},typed.httpStatus??null);
  if(typed.httpStatus===429)return {ok:true,status:'waiting',diagnostic_code:'RATE_LIMIT',provider_http_status:429,retryAt:typed.retryAt,report_from:from,report_to:to};
  return {ok:false,error,...(typed.httpStatus?{diagnostic_code:[401,403].includes(typed.httpStatus)?'AUTH':'PROVIDER_HTTP',provider_path:(e as {providerPath?:string}).providerPath}:{}),provider_http_status:typed.httpStatus??null,report_from:from,report_to:to,progress:state,stack:safeStackFrames(e)};
 }
}
async function syncAds(from:string,to:string,deadline:number,scheduled=false,preferV4=false,background=false){
 return exclusiveOperation("wb-advertising",async()=>{
  const db=createAdminClient();
  if(scheduled){
   const historyStart=preferV4?'2026-10-01':shift(to,-79);
   const [windows,saved]=await Promise.all([
    readSchedulerAdvertisingWindows(db,historyStart,to),
    (async()=>{
     const rows:{snapshot_day:string}[]=[];
     for(let offset=0;;offset+=1000){
      const page=await db.from('wb_finance_ad_snapshots').select('snapshot_day')
       .gte('snapshot_day',shift(historyStart,-27)).lte('snapshot_day',to).order('snapshot_day').range(offset,offset+999);
      if(page.error)throw page.error;
      rows.push(...page.data);
      if(page.data.length<1000)return {data:rows,error:null};
     }
    })(),
   ]);
   if(saved.error)throw saved.error;
   const covered=new Set((saved.data??[]).map(r=>r.snapshot_day));
   let priorityDay=null,adjacentDay=null;
   if(preferV4){
    const keys=days(shift(to,-2),to).map(d=>advertisingWindowKey(d,d));
    const recent=await db.from('wb_sync_state').select('sync_key,stage,last_message').in('sync_key',keys);
    if(recent.error)throw recent.error;
    priorityDay=dueBillingDay(recent.data??[],to,covered,Date.now());
    if(priorityDay?.from===to){
     const other=dueBillingDay(recent.data??[],to,new Set([...covered,to]),Date.now());
     if(other?.from===shift(to,-1))adjacentDay=other;
    }
   }
   const daily:{from:string;retryAt:string}[]=preferV4?historyDates(windows,covered,to):[];
   const oldPending=daily.some(w=>w.from<from);
   const unstarted=preferV4?days(from,to).reverse().find(d=>!covered.has(d)&&!daily.some(w=>w.from===d)):null;
   const history=preferV4&&!priorityDay&&!unstarted&&background?
    await selectHistoryWindow(db,windows,covered,from,to,Date.now()):null;
   const fallback=chooseSchedulerAdvertisingWindow(from,to,covered,windows,Date.now(),!background,preferV4);
   const selected=priorityDay??(unstarted?{key:advertisingWindowKey(unstarted,unstarted),from:unstarted,to:unstarted}:
     history?.selected??fallback);
   // Do not replay an already published range when only archived dates remain.
   if(preferV4&&(selected.from!==selected.to||covered.has(selected.from)||history&&!history.selected)){
    const next=daily.map(w=>Date.parse(w.retryAt)).filter(t=>t>Date.now());
    return {ok:true,status:daily.length?'waiting':'complete',archive_pending:oldPending,
     retryAt:new Date(Math.min(Date.now()+5*60000,...next)).toISOString()};
   }
   const result=await executeAds(selected.from,selected.to,deadline,selected.key,true,'seedKey' in selected&&typeof selected.seedKey==='string'?selected.seedKey:undefined,preferV4,false,history?.days,
    'repair' in selected&&Array.isArray(selected.repair)?selected.repair:undefined);
   // Once yesterday is verified the worker moves to the slower history
   // lane. If the preceding ledger was also due, verify it in the same lock
   // while there is still request budget. Do not replay campaigns.
   if(adjacentDay&&result.ok&&'billing_ledger_verified' in result&&result.billing_ledger_verified&&
    !('provider_http_status' in result&&result.provider_http_status===429)&&Date.now()<deadline-100000){
    await executeAds(adjacentDay.from,adjacentDay.to,deadline,adjacentDay.key,true,undefined,true,true);
   }
   const retryAt=advertisingRouteRetryAt(selected,result,from,to,covered,windows,Date.now(),!background,preferV4?60000:900000,preferV4);
   const limited=result.provider_http_status===429||result.diagnostic_code==='RATE_LIMIT';
   const next=preferV4&&result.ok&&!limited?new Date(Math.min(Date.parse(retryAt??'')||Infinity,Date.now()+60000)).toISOString():retryAt;
   return {...result,...(next?{retryAt:next}:{}),archive_pending:oldPending,
     retry_scope:limited?'provider':'window',report_from:selected.from,report_to:selected.to};
  }
  const [states,saved]=await Promise.all([
   db.from('wb_sync_state').select('sync_key,stage,last_message').in('sync_key',[RECENT_KEY,HISTORY_KEY]),
   db.from('wb_finance_ad_snapshots').select('snapshot_day').gte('snapshot_day','2026-10-01').lte('snapshot_day',to),
  ]);
  if(states.error)throw states.error;if(saved.error)throw saved.error;
  const state=(key:string)=>{const s=states.data?.find(x=>x.sync_key===key);try{return {...JSON.parse(s?.last_message??'{}'),stage:s?.stage};}catch{return null;}};
  const covered=new Set((saved.data??[]).map(r=>r.snapshot_day));
  const selected=chooseAdvertisingWindow(from,to,covered,state(RECENT_KEY),state(HISTORY_KEY));
  // Older checkpoints that overlap the current window are not deleted.
  // Resume their missing dates after current coverage, using the old key.
  const result=await executeAds(selected.from,selected.to,deadline,selected.key);
  return {...result,report_from:selected.from,report_to:selected.to};
 },()=>({ok:true,status:"busy",reason:"SYNC_BUSY",retryAt:new Date(Date.now()+60000).toISOString()}));
}
function scheduledAuxError(error:unknown,component:'orders'|'storage',from:string,to:string){
 const e=error as {message?:string;httpStatus?:number;retryAt?:string;providerPath?:string;code?:string;name?:string}|null;
 const http=typeof e?.httpStatus==='number'?e.httpStatus:null;
 const message=e?.message??"";
 const category=http===429?"RATE_LIMIT":http===401||http===403||/WB_READ_TOKEN/.test(message)?"AUTH":http!==null?"PROVIDER_HTTP":/fetch failed|timeout|ECONNRESET|ENOTFOUND/i.test(message)||e?.name==="TimeoutError"?"NETWORK":/неожиданный формат|не содержит подтверждённых|taskId отсутствует/.test(message)?"REPORT_PARSE_FAILED":e?.code?"DATABASE":"UNCONFIRMED";
 return {ok:false,component,diagnostic_code:category,diagnostic_step:category==="DATABASE"?component+"_write":component+"_provider",provider_http_status:http,provider_path:e?.providerPath??null,report_from:from,report_to:to,retryAt:e?.retryAt??null};
}
const storageDay=(row:Json)=>String(row.date??row.dt??row.originalDate??'').slice(0,10);
function storageAmount(row:Json){
 const raw=row.warehousePrice??row.storageFee??row.amount??row.calcAmount;
 return typeof raw==='number'||typeof raw==='string'&&raw.trim()!==''?Number(raw):NaN;
}
async function saveStorage(localId:string,from:string,to:string,remoteId:string,body:unknown){
 const list=Array.isArray(body)?body:Array.isArray((body as {data?:unknown})?.data)?(body as {data:Json[]}).data:null;
 if(!list)throw Error('WB: отчёт по хранению не содержит подтверждённых данных');
 const now=new Date().toISOString(),records=(list as Json[]).filter(row=>storageDay(row)>=from&&storageDay(row)<=to).map((row,index)=>{const raw=JSON.stringify(row),day=storageDay(row);return {snapshot_day:day,row_key:createHash('sha1').update(raw+'|'+index).digest('hex'),nm_id:num(row.nmId)||null,article:String(row.vendorCode??row.supplierArticle??''),warehouse:String(row.warehouse??row.warehouseName??''),amount:storageAmount(row),payload:row,captured_at:now};});
 if(!records.length||records.length!==list.length||records.some(r=>!Number.isFinite(r.amount)))
  throw Error('WB: отчёт по хранению не содержит подтверждённых данных');
 const db=createAdminClient();
 const published=await db.rpc('panda_publish_storage',{p_id:localId,p_remote:remoteId,p_rows:records});
 if(published.error)throw published.error;
 return {ok:true,from,to,rows:records.length,remote_task_id:remoteId};
}

async function syncStorage(from:string,to:string,deadline:number,scheduled=false){
 const token=((await getIntegrationSecret("wb_read_token"))||process.env.WB_TEST_TOKEN||'').trim();if(!token)throw Error('Не найден WB_READ_TOKEN');const db=createAdminClient();
 const {data:existingTask,error}=await db.from('wb_finance_storage_tasks').select('*').in('status',['pending','generating']).order('created_at').limit(1).maybeSingle();if(error)throw error;
 let task=existingTask;
 if(!task){
  const older=financeDays(recoveryStart,earlierRecoveryEnd(from));
  const expected=[...older,...days(from,to)];
  const covered=await db.from('wb_finance_storage_snapshots').select('snapshot_day').in('snapshot_day',expected);
  if(covered.error)throw covered.error;
  const set=new Set((covered.data??[]).map(x=>x.snapshot_day));
  const missing=[...days(from,to),...older].filter(day=>!set.has(day));
  if(scheduled&&!missing.length)return {ok:true,status:'complete',from,to,rows:0,cached:true};
  const dateFrom=scheduled&&missing.includes(to)?to:missing[0]??shift(to,-6);
  const dateTo=scheduled?dateFrom:missing.length?missing.filter(day=>day>=dateFrom&&day<=shift(dateFrom,7)).at(-1)!:to;
  const created=await db.from('wb_finance_storage_tasks').upsert({date_from:dateFrom,date_to:dateTo,status:'pending',remote_task_id:null,retry_at:null,last_error:null,updated_at:new Date().toISOString()},{onConflict:'date_from,date_to'}).select('*').single();if(created.error)throw created.error;task=created.data;
 }
 if(scheduled&&task.retry_at&&Date.parse(task.retry_at)>Date.now())return {ok:true,status:'generating',from:task.date_from,to:task.date_to,remote_task_id:task.remote_task_id,retryAt:task.retry_at};
 let remote=task.remote_task_id as string|null;
 if(!remote){const url=new URL('https://seller-analytics-api.wildberries.ru/api/v1/paid_storage');url.searchParams.set('dateFrom',task.date_from);url.searchParams.set('dateTo',task.date_to);const created=await request(url.toString(),token) as Json|null;remote=String((created?.data as Json|undefined)?.taskId??created?.taskId??'');if(!remote)throw Error('WB storage: taskId отсутствует в ответе');const saved=await db.from('wb_finance_storage_tasks').update({remote_task_id:remote,status:'generating',updated_at:new Date().toISOString()}).eq('id',task.id);if(saved.error)throw saved.error;}
 while(Date.now()<deadline-47000){const status=await request('https://seller-analytics-api.wildberries.ru/api/v1/paid_storage/tasks/'+encodeURIComponent(remote)+'/status',token) as Json|null;const value=String((status?.data as Json|undefined)?.status??status?.status??'').toLowerCase();if(['done','completed','ready','success'].includes(value)){const downloaded=await request('https://seller-analytics-api.wildberries.ru/api/v1/paid_storage/tasks/'+encodeURIComponent(remote)+'/download',token);return saveStorage(task.id,task.date_from,task.date_to,remote,downloaded);}await sleep(5500);}
 await db.from('wb_finance_storage_tasks').update({status:'generating',retry_at:new Date(Date.now()+60000).toISOString(),updated_at:new Date().toISOString()}).eq('id',task.id);
 return {ok:true,status:'generating',from:task.date_from,to:task.date_to,remote_task_id:remote,retryAt:new Date(Date.now()+60000).toISOString()};
}

export async function runAuxiliarySync(scope:'all'|'ads'|'core'|'orders'|'storage'='all', scheduled=false,preferV4=false,background=false){
 const today=date(new Date(Date.now()+7*3600000)),to=shift(today,-1),from=shift(to,-27),deadline=Date.now()+155000;
 if(scope==='ads'){const advertising=await syncAds(from,to,deadline,scheduled,preferV4,background);return {ok:advertising.ok,from,to,advertising};}
 const orders=scope==='storage'?{ok:true,status:'separate'}:await Promise.resolve().then(async()=>{
  if(!scheduled)return syncOrders(from,to);
  const db=createAdminClient(),key='wb_scheduler_orders_'+to;
  const cached=await db.from('wb_sync_state').select('stage,last_message').eq('sync_key',key).maybeSingle();
  if(cached.error)throw cached.error;
  if(cached.data?.stage==='complete'){
   const value=JSON.parse(cached.data.last_message??'null');
   if(value?.ok===true&&value.complete===true)return value as Awaited<ReturnType<typeof syncOrders>>;
  }
  const previous=await db.from('wb_sync_state').select('stage').eq('sync_key','wb_scheduler_orders_'+shift(to,-1)).maybeSingle();
  if(previous.error)throw previous.error;
  const value=await syncOrders(from,to,previous.data?.stage==='complete'?to:from);
  if(value.complete){const saved=await db.from('wb_sync_state').upsert({sync_key:key,stage:'complete',last_message:JSON.stringify(value),updated_at:new Date().toISOString()},{onConflict:'sync_key'});if(saved.error)throw saved.error;}
  return value;
 }).catch(e=>scheduled?scheduledAuxError(e,'orders',from,to):({ok:false,error:e instanceof Error?e.message:String(e)}));
 const [advertising,storage]=await Promise.all([
  scope!=='all'?Promise.resolve({ok:true,status:'separate'}):Promise.resolve().then(()=>syncAds(from,to,deadline,scheduled)).catch(e=>({ok:false,error:e instanceof Error?e.message:String(e)})),
  scope==='orders'?Promise.resolve({ok:true,status:'separate'}):Promise.resolve().then(()=>syncStorage(from,to,deadline,scheduled)).catch(e=>scheduled?scheduledAuxError(e,'storage',from,to):({ok:false,error:e instanceof Error?e.message:String(e)}))
 ]);
 return {ok:scope==='orders'?orders.ok:scope==='storage'?storage.ok:Boolean(orders.ok||(scope!=="core"&&advertising.ok)||storage.ok),from,to,orders,advertising,storage};
}

export async function GET(req:NextRequest){if(!process.env.CRON_SECRET||req.headers.get('authorization')!=='Bearer '+process.env.CRON_SECRET)return json({ok:false,error:'Unauthorized'},401);const scope=req.nextUrl.searchParams.get('scope')==='ads'?'ads':'all';const result=await runAuxiliarySync(scope);return json(result,result.ok?200:503);}
export async function POST(req:NextRequest){try{await adminAccess();const scope=req.nextUrl.searchParams.get('scope')==='ads'?'ads':'all';const result=await runAuxiliarySync(scope);return json(result,result.ok?200:503);}catch(e){return json({ok:false,error:e instanceof Error?e.message:String(e)},403);}}
