import {NextRequest,NextResponse} from 'next/server';
import {createAdminClient} from '../../../../lib/supabase/admin';
import {runAuxiliarySync} from '../wb-finance-aux-sync/route';
import {advertisingWindowKey,dailyAdvertisingBillingEvidence} from '@/lib/wb/advertising-recovery.mjs';
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=300;
async function executeSchedulerGet(request:NextRequest){
 const secret=process.env.CRON_SECRET;
 if(!secret||request.headers.get('authorization')!=='Bearer '+secret)
  return NextResponse.json({error:'Unauthorized'},{status:401});
 try{
 const scheduled=Boolean(request.headers.get('X-Panda-Scheduler-Attempt'));
 const v8=scheduled&&request.headers.get('X-Panda-Scheduler-Engine')==='8'&&request.headers.get('X-Panda-Scheduler-Route')==='/api/agents/wb-finance-ads-cron';
 const background=v8&&request.headers.get('X-Panda-Scheduler-Background')==='1';
 const result=await runAuxiliarySync('ads',scheduled,scheduled&&request.headers.get('X-Panda-Scheduler-Engine')==='8',background);
 const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 const to=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 const from=new Date(Date.parse(to+'T00:00:00Z')-27*86400000).toISOString().slice(0,10);
 const db=createAdminClient();
 const {data,error}=await db.from('wb_finance_ad_snapshots').select('snapshot_day').gte('snapshot_day',from).lte('snapshot_day',to);
 if(error)throw error;
 const covered=new Set((data??[]).map(x=>x.snapshot_day));
 const missing=28-covered.size;
 // This is a separate confirmation of yesterday's operational result.
 // Never write a fake full-coverage snapshot or change the financier.
 let confirmation:Record<string,unknown>|null=null;
 if(v8){
  if(covered.has(to))confirmation={state:"full",day:to};
  else{
   const r=await db.from("wb_sync_state").select("stage,last_message")
    .eq("sync_key",advertisingWindowKey(to,to)).maybeSingle();
   if(r.error)throw r.error;
   if(r.data?.stage==="partial"||r.data?.stage==="complete"){
    let cp=null;try{cp=JSON.parse(r.data.last_message??"null");}catch{}
    const evidence=dailyAdvertisingBillingEvidence(cp,to,Date.now());
    if(evidence){
     // Verify that each charged campaign actually has stored SKU rows for
     // this day. A stored zero-cost conversion alone cannot prove spend.
     if(evidence.state==="billing_verified"){
      const observed=new Set<number>();
      for(let i=0;i<evidence.billed_ids.length;i+=50){
       const rows=await db.from("wb_finance_ad_daily").select("campaign_id,nm_id,spend")
        .eq("snapshot_day",to).in("campaign_id",evidence.billed_ids.slice(i,i+50))
        .order("campaign_id").order("nm_id").limit(1000).abortSignal(AbortSignal.timeout(4000));
       if(rows.error)throw rows.error;
       for(const row of rows.data??[]){
        const amount=Number(row.spend),sku=Number(row.nm_id);
        if(Number.isSafeInteger(sku)&&sku>0&&Number.isFinite(amount)&&amount>0)observed.add(Number(row.campaign_id));
       }
      }
      if(evidence.billed_ids.some(id=>!observed.has(id)))evidence.state="incomplete";
     }
     confirmation={state:evidence.state,day:to,billed_campaigns:evidence.billed_campaigns,
      billed_confirmed:evidence.billed_confirmed,pending_campaigns:evidence.pending_campaigns};
    }
   }
  }
 }
 const ad=(result as {advertising?:Record<string,unknown>}).advertising??{};
 const category=ad.diagnostic_code;
 const safeResult=result.ok===true&&ad.ok===true&&
  (ad.status==="complete"||["waiting","partial"].includes(String(ad.status)))&&
  (category==null||category==="WB_EMPTY_RESPONSE"&&[200,204].includes(Number(ad.provider_http_status)));
 const accepted=Boolean(v8&&safeResult&&confirmation&&["full","billing_verified"].includes(String(confirmation.state)));
 const warning=accepted&&missing>0?{kind:"WB_ADVERTISING_PARTIAL",report_day:to,daily_coverage:confirmation?.state,
  billed_campaigns:confirmation?.billed_campaigns??null,billed_confirmed:confirmation?.billed_confirmed??null,
  pending_campaigns:confirmation?.pending_campaigns??null}:null;
 return NextResponse.json({...result,coverage_complete:covered.size===28,recent_coverage_complete:covered.has(to),history_missing_days:missing,
  ...(v8?{wb_daily_confirmation:confirmation,wb_daily_accepted:accepted,warning_reports:warning?missing:0,report_warning:warning}:{})},{status:result.ok?200:503});}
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
