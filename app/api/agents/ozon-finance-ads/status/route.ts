import {ozonAdSlot} from "@/infra/scheduler/schedule.mjs";
import {reportRetry} from "@/lib/ozon/report-retry.mjs";
import {NextRequest,NextResponse} from 'next/server';
import {financeAccess} from '../../../../../lib/yandex/finance-access';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store'};
const valid=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&
 Number.isFinite(Date.parse(day))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;

/** Read-only, admin-only progress endpoint. Never initiates provider reports,
 * changes campaign accounting, or exposes Ozon credentials. */
export async function GET(request:NextRequest){
 try{
  const db=await financeAccess(undefined, "ozon", false);
  const from=request.nextUrl.searchParams.get('from')??'';
  const to=request.nextUrl.searchParams.get('to')??'';
  const span=Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z');
  if(!valid(from)||!valid(to)||span<0||span>30*86400000)
   return NextResponse.json({ok:false,error:'Неверный период (максимум 31 день)'},{status:400,headers});
  const [latest,covered,jobs,control]=await Promise.all([
   db.from('ozon_finance_ad_sku_daily').select('synced_at')
    .eq('account_key','main').gte('day',from).lte('day',to)
    .order('synced_at',{ascending:false}).limit(1).maybeSingle(),
   db.from('ozon_seller_ad_coverage').select('day')
    .eq('account_key','main').gte('day',from).lte('day',to),
   db.from('ozon_finance_ad_sync_jobs').select('id,status,date_from,date_to')
    .eq('account_key','main').lte('date_from',to).gte('date_to',from)
    .order('date_to',{ascending:false}).limit(250),
   db.from('ozon_finance_ad_worker_control')
    .select('last_phase,last_error,retry_after,updated_at')
    .eq('account_key','main').maybeSingle(),
  ]);
  if(latest.error)throw latest.error;
  if(covered.error)throw covered.error;
  if(jobs.error)throw jobs.error;
  if(control.error)throw control.error;
  const ids=(jobs.data??[]).map(j=>j.id);
  const tasks:{job_id:number;status:string;metrics_ready:boolean}[]=[];
  const details:{day:string;campaign_id:string;status:string;reason:string|null;retry_at:string|null}[]=[];
  for(let start=0;ids.length;start+=1000){
   const stats=await db.from('ozon_finance_ad_campaign_tasks')
    .select('job_id,day,campaign_id,status,metrics_ready,last_error').in('job_id',ids).lte('day',to).gte('date_to',from)
    .order('id').range(start,start+999);
   if(stats.error)throw stats.error;
   for(const t of stats.data){
    if(t.status!=="archived")tasks.push(t);
    if(t.status==="complete"&&t.metrics_ready)continue;
    const retry=reportRetry(t.last_error);
    if(t.status==="archived"&&details.length>=100)continue;
    details.push({day:t.day,campaign_id:t.campaign_id,status:t.status,
      reason:typeof retry?.reason==="string"&&/^[A-Z0-9_]{1,60}$/.test(retry.reason)?retry.reason:null,
      retry_at:t.status==="failed"?ozonAdSlot(retry?.retryAt):null});
   }
   if(stats.data.length<1000)break;
  }
  const cpo=await db.from("ozon_finance_ad_campaign_tasks")
    .select("day,status,rows_saved,last_error").eq("campaign_id","CPO_SELECTED")
    .in("job_id",ids.length?ids:[-1]).gte("day",from).lte("day",to).order("day");
  if(cpo.error)throw cpo.error;
  const snapshots=await db.from("ozon_cpo_snapshots").select("day,items,received_at")
    .eq("account_key","main").gte("day",from).lte("day",to).order("received_at",{ascending:false});
  if(snapshots.error)throw snapshots.error;
  const order_reports=(cpo.data??[]).map(task=>{
    const report=snapshots.data?.find(s=>s.day===task.day);
    const reason=reportRetry(task.last_error)?.reason;
    return {day:task.day,status:task.status,rows:report?.items?.length??0,
      amount:report?.items?.reduce((s:number,r:{expense:number})=>s+Math.round(r.expense*100),0)/100||0,
      error:typeof reason==="string"&&/^[A-Z0-9_]{1,60}$/.test(reason)?reason:null};
  });
  // The orders report is one daily task. Surface its actual Seller numbers.
  const seller=await db.rpc("ozon_seller_campaigns",{p_from:from,p_to:to});
  if(seller.error)throw seller.error;
  const orderIds=new Map<string,Set<string>>();
  for(const c of seller.data.charges){
    if(c.type_id!=="54"||!c.cents||!c.valid||!/^\d{4,20}$/.test(c.campaign))continue;
    if(!orderIds.has(c.day))orderIds.set(c.day,new Set());
    orderIds.get(c.day)!.add(c.campaign);
  }
  const task_details=details.sort((a,b)=>Number(a.status==="archived")-Number(b.status==="archived")||b.day.localeCompare(a.day))
   .slice(0,100).map(t=>({...t,ids:t.campaign_id==="CPO_SELECTED"?[...orderIds.get(t.day)??[]]:[t.campaign_id]}));
  const loaded=tasks.filter(t=>t.status==='complete'&&t.metrics_ready).length;
  const total=tasks.length;
  const pendingDays=(jobs.data??[]).filter(j=>j.status!=='complete'&&
   !tasks.some(t=>t.job_id===j.id)).length;
  return NextResponse.json({ok:true,from,to,order_reports,task_details,latest_sku_update:latest.data?.synced_at??null,
   campaigns_total:total,campaigns_confirmed:loaded,
   campaigns_pending:total-loaded,unstarted_job_windows:pendingDays,
   complete_days:(covered.data??[]).length,
   expected_days:Math.round(span/86400000)+1,
   worker_phase:control.data?.last_phase??null,
   worker_retry_after:control.data?.retry_after??null,
  },{headers});
 }catch(e){
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Не удалось проверить рекламную очередь'},
   {status:403,headers});
 }
}
