import "server-only";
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
  {route:"/api/agents/wb-finance-cron",label:"Реклама",table:"wb_finance_ad_snapshots",column:"snapshot_day",days:28},
  {route:"/api/agents/wb-finance-ads-cron",label:"Реклама",table:"wb_finance_ad_snapshots",column:"snapshot_day",days:28},
  {route:"/api/agents/wb-finance-history-cron",label:"Исторические финансовые дни",table:"wb_finance_daily_snapshots",column:"snapshot_day",days:2,from:"2026-10-01",to:"2026-10-02"},
  {route:"/api/agents/yandex-finance-cron",label:"Финансовые дни",table:"yandex_finance_daily_snapshots",column:"snapshot_day",days:28},
  {route:"/api/agents/yandex-finance-campaigns-cron",label:"Рекламные отчёты (продажи и показы)",table:"yandex_promotion_jobs",column:"day",days:28,kind:true},
];
const recoverySpecs=specs.filter(spec=>!spec.sku&&!spec.from&&spec.route!=="/api/agents/wb-finance-ads-cron")
  .map(spec=>({...spec,label:spec.label+" · восстановление ноября",from:recoveryStart,to:recoveryEnd}));
/** Read-only, on-demand component checks. Coverage is not a full-stage completion receipt. */
export async function readSchedulerCoverage(target:string){
  return Promise.all([...specs,...recoverySpecs].map(async s=>{
    const from=s.from??shiftDay(target,1-s.days),to=s.to&&s.to<target?s.to:target;
    const days=financeDays(from,to);
    const expected=s.kind?days.flatMap(day=>[day+"|sales",day+"|shows"]):days;
    const info={route:s.route,label:s.label,from,to,expected:expected.length};
    try{
      let q=createAdminClient().from(s.table).select(s.kind?"day,kind":s.column).gte(s.column,from).lte(s.column,to);
      if(s.account)q=q.eq("account_key","main");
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
