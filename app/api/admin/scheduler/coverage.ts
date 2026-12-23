import "server-only";
import {advertisingWindowKey,billedSkuDays} from "@/lib/wb/advertising-recovery.mjs";
import {createAdminClient} from "@/lib/supabase/admin";
import {recoveryStart,recoveryEnd,financeDays} from "@/lib/server/november-finance-recovery";
import {shiftDay} from "@/app/admin/scheduler/model.mjs";

type Spec={route:string;label:string;table:string;column:string;days:number;account?:boolean;from?:string;to?:string;kind?:boolean;sku?:boolean};
const specs:Spec[]=[
  {route:"/api/agents/ozon-finance-cron",label:"Финансовые дни",table:"ozon_finance_sync_days",column:"day",days:28,account:true},
  {route:"/api/agents/ozon-finance-ads",label:"Реклама: покрытие отчётов",table:"ozon_finance_ad_coverage",column:"day",days:28,account:true},
  {route:"/api/agents/ozon-finance-ads",label:"CPC по SKU за сутки",table:"ozon_finance_ad_sku_sync_status",column:"day",days:1,account:true,sku:true},
  {route:"/api/agents/wb-finance-cron",label:"Финансовые отчёты",table:"wb_finance_daily_snapshots",column:"snapshot_day",days:31},
  {route:"/api/agents/wb-finance-cron",label:"Хранение",table:"wb_finance_storage_snapshots",column:"snapshot_day",days:28},
  {route:"/api/agents/wb-finance-ads-cron",label:"Реклама · кампании со списаниями и расходами по артикулам",table:"wb_finance_ad_daily",column:"snapshot_day",days:28},
  {route:"/api/agents/wb-finance-ads-cron",label:"Реклама · полная статистика всех кампаний",table:"wb_finance_ad_snapshots",column:"snapshot_day",days:28},
  {route:"/api/agents/wb-finance-history-cron",label:"Исторические финансовые дни",table:"wb_finance_daily_snapshots",column:"snapshot_day",days:2,from:"2026-10-01",to:"2026-10-02"},
  {route:"/api/agents/yandex-finance-cron",label:"Финансовые дни",table:"yandex_finance_daily_snapshots",column:"snapshot_day",days:28},
  {route:"/api/agents/yandex-finance-campaigns-cron",label:"Рекламные отчёты (продажи и показы)",table:"yandex_promotion_jobs",column:"day",days:28,kind:true},
];
const recoverySpecs=specs.filter(spec=>!spec.sku&&!spec.from)
  .map(spec=>({...spec,label:spec.label+" · восстановление ноября",from:recoveryStart,to:recoveryEnd}));
/** Read-only, on-demand component checks. Coverage is not a full-stage completion receipt. */
export async function readSchedulerCoverage(target:string){
  return Promise.all([...specs,...recoverySpecs].map(async s=>{
    const from=s.from??shiftDay(target,1-s.days),to=s.to&&s.to<target?s.to:target;
    const days=financeDays(from,to);
    const expected=s.kind?days.flatMap(day=>[day+"|sales",day+"|shows"]):days;
    const info={route:s.route,label:s.label,from,to,expected:expected.length};
    try{
      if(s.table==="wb_finance_ad_daily"){
        const db=createAdminClient(),signal=AbortSignal.timeout(6000);
        const states=await db.from("wb_sync_state").select("sync_key,stage,last_message")
          .in("sync_key",days.map(day=>advertisingWindowKey(day,day))).abortSignal(signal);
        if(states.error)throw states.error;
        const rows=[];
        for(let offset=0;;offset+=1000){
          const page=await db.from("wb_finance_ad_daily").select("snapshot_day,campaign_id,nm_id,spend")
            .gte("snapshot_day",from).lte("snapshot_day",to).order("snapshot_day").order("campaign_id")
            .order("nm_id").range(offset,offset+999).abortSignal(signal);
          if(page.error)throw page.error;
          rows.push(...page.data);
          if(page.data.length<1000)break;
        }
        const issues=new Map<string,{reason:string;ids:number[]}>();
        const verified=billedSkuDays(days,states.data,rows,Date.now(),issues);
        const reasons:Record<string,string>={};
        for(const [day,issue] of issues){
          reasons[day]=issue.reason==="sku"?"сверка сумм по артикулам":issue.reason==="campaign"?"статистика кампаний со списаниями":"проверка реестра";
        }
        return {...info,available:true,present:verified.size,reasons,missing:days.filter(day=>!verified.has(day))};
      }
      let q=createAdminClient().from(s.table).select(s.kind?"day,kind":s.column).gte(s.column,from).lte(s.column,to);
      if(s.account)q=q.eq("account_key","main");
      if(s.table==="wb_finance_daily_snapshots")q=q.gt("line_count",0);
      if(s.kind)q=q.eq("status","complete");
      if(s.sku)q=q.eq("source","cpc_sku_current").in("status",["complete","empty"]);
      const r=await q.limit(1000).abortSignal(AbortSignal.timeout(4000));
      if(r.error||(r.data??[]).length>=1000)return {...info,available:false,present:null,missing:[] as string[]};
      const found=new Set((r.data??[] as unknown[]).map(raw=>{
        const row=raw as unknown as Record<string,unknown>;
        return s.kind?String(row.day)+"|"+String(row.kind):String(row[s.column]);
      }));
      const missing=expected.filter(key=>!found.has(key));
      return {...info,available:true,present:expected.length-missing.length,missing};
    }catch{return {...info,available:false,present:null,missing:[] as string[]};}
  }));
}
