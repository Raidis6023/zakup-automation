import { level } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import PageHeader from "../ui/PageHeader";
import { createAdminClient } from "@/lib/supabase/admin";
import { ChinaPlanningUnavailable, procurementDay, readChinaPlanProducts } from "@/lib/procurement/china-data";
import { recommendDispatch } from "@/lib/procurement/china-plan";
import ZakupLegacyPage from "./ZakupLegacyPage";
import ChinaTransportPlanClient from "./ChinaTransportPlanClient";
import { refreshDemand } from "@/lib/procurement/refresh";
import { readProcurementStockSources } from "@/lib/procurement/reference-data";
import {notFound} from "next/navigation";
import ZakupCalculationInfo from "./ZakupCalculationInfo";
import ZakupProductsSectionClient from "./ZakupProductsSectionClient";
import ZakupProductsTableClient, { type ZakupTableItem } from "./ZakupProductsTableClient";
import "./zakup-reference.css";
import "./zakup-layout-v2.css";
import "./china-transport-plan.css";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Run = {
  id: string;
  calculated_at: string;
  sales_date_from?: string;
  sales_date_to?: string;
};

function stamp(value?: string) {
  if (!value) return "—";
  return new Date(value).toLocaleString("ru-RU", {
    timeZone: "Asia/Krasnoyarsk", dateStyle: "short", ...(value.includes("T") ? { timeStyle: "short" } : {}),
  });
}

export default async function ZakupPage() {
  const purchase=level(await workScope(),"purchase");
  if(!purchase)notFound();
  const {refresh,fby}=await refreshDemand();
  const {sources}=await readProcurementStockSources();
  const { data, error } = await createAdminClient().rpc("get_china_dashboard");
  const dashboard = data as { run: Run | null; items: ZakupTableItem[] } | null;
  const run = dashboard?.run;
  let items = dashboard?.items ?? [];
  const today = procurementDay();
  let plans: ReturnType<typeof recommendDispatch> = { best: null, current: [], future: [], split: null };
  let products: Awaited<ReturnType<typeof readChinaPlanProducts>> = [];
  let problem = error ? "Не удалось загрузить расчёт закупа" : "";
  const yesterday=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
  let live=!run||refresh==="failed"||refresh==="busy"||!run.sales_date_to||run.sales_date_to<yesterday;
  if(run&&!live){
    try{
      products=await readChinaPlanProducts(run.id,items);
      plans=recommendDispatch(today,products);
    }catch{live=true}
  }
  if(live){
    try{
      const result=await createAdminClient().rpc("proc_available_plan_inputs",{p_run_id:run?.id??null});
      if(result.error||!result.data)throw Error("Нет оперативных данных");
      const current=Object.values(result.data) as ZakupTableItem[];
      products=await readChinaPlanProducts(run?.id??null,current,true,result.data);
      plans=recommendDispatch(today,products);
      const included=new Set(products.map(p=>p.id));
      items=current.filter(row=>included.has(row.calculation_item_id)).map(row=>({...row,avg_sales_per_day:Number(row.sales_28_days??0)/28}));
      problem="Расчёт по доступным источникам. Проверьте полноту продаж за 28 дней.";
    }catch{
      if(run){
        try{products=await readChinaPlanProducts(run.id,items);plans=recommendDispatch(today,products);live=false}
        catch(issue){if(issue instanceof ChinaPlanningUnavailable)return <ZakupLegacyPage/>}
      }
      problem="Не удалось проверить актуальность источников";
    }
  }
  if(live)for(const source of sources)source.used=source.date;
  const notes=sources.flatMap(v=>v.error||!v.used?[v.name+" · нет подтверждённых остатков"]:v.used.slice(0,10)<yesterday||v.date!==v.used?[v.name+" · учтены остатки на "+stamp(v.used)]:[]);

  if(!live&&(!run?.sales_date_to||run.sales_date_to<yesterday))notes.push("Продажи доступны по "+stamp(run?.sales_date_to));
  if(problem)notes.push(problem);
  if(!fby)notes.push("Яндекс Маркет · не удалось подтвердить выкупы FBY за все 28 дней. Возможен расчёт по дате заказа.");
  const productsById = new Map(products.map(product => [product.id, product]));
  const stockItems = items.map(item => {
    const current = productsById.get(item.calculation_item_id);
    return {
      ...item,
      active_ved_quantity: current?.arrivals.reduce((sum, entry) => sum + entry.units, 0) ?? null,
      forecast_gap_date: plans.current[0]?.lines.find(line => line.product.id === item.calculation_item_id)?.firstGap?.start,
    };
  });

  return <main className="page zakup-reference-page china-transport-page">
    <div className="container">
      <PageHeader variant="zakup" title="Китай — расчёт потребности" />

      <div className="china-plan-workspace">
        <ChinaTransportPlanClient notes={notes} key={run?.id ?? "new"} today={today} runId={run?.id ?? null} plans={plans}
        calculation={<>
          <div className="zakup-v2-action-controls">
            <ZakupCalculationInfo />

          </div>
          <div className="china-plan-freshness">
            <strong>Последний расчёт: {stamp(live?new Date().toISOString():run?.calculated_at)}</strong>
            <span>Продажи: {stamp(live?new Date(Date.parse(today)-28*86400000).toISOString().slice(0,10):run?.sales_date_from)} – {stamp(live?yesterday:run?.sales_date_to)}</span>
            <details><summary style={{cursor:"pointer"}}>Источники данных{notes.length?" · замечаний "+notes.length:""}</summary>
              {sources.map(v=><div key={v.name}>{v.name} · {stamp(v.used)}</div>)}
              {notes.map(n=><div key={n}>{n}</div>)}
            </details>
          </div>
        </>}
        />
      </div>
      <ZakupProductsSectionClient skuCount={items.length}>
        <ZakupProductsTableClient items={stockItems} today={today} />
      </ZakupProductsSectionClient>
    </div>
  </main>;
}
