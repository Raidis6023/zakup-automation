import { level } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import PageHeader from "../ui/PageHeader";
import { createAdminClient } from "@/lib/supabase/admin";
import { ChinaPlanningUnavailable, procurementDay, readChinaPlanProducts } from "@/lib/procurement/china-data";
import { recommendDispatch } from "@/lib/procurement/china-plan";
import ZakupLegacyPage from "./ZakupLegacyPage";
import ChinaTransportPlanClient from "./ChinaTransportPlanClient";
import ZakupCalculateButton from "./ZakupCalculateButton";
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
  const { data, error } = await createAdminClient().rpc("get_china_dashboard");
  const dashboard = data as { run: Run | null; items: ZakupTableItem[] } | null;
  const run = dashboard?.run;
  const items = dashboard?.items ?? [];
  const today = procurementDay();
  let plans: ReturnType<typeof recommendDispatch> = { best: null, current: [], future: [], split: null };
  let products: Awaited<ReturnType<typeof readChinaPlanProducts>> = [];
  let problem = error ? "Не удалось загрузить расчёт закупа" : "";
  if (!run && !problem) {
    const probe = await createAdminClient().rpc("get_china_transport_plan_inputs", { p_run_id: null });
    if (probe.error?.code === "PGRST202" || probe.error?.code === "42883") return <ZakupLegacyPage />;
  }
  if (run && !problem) {
    try {
      products = await readChinaPlanProducts(run.id, items);
      plans = recommendDispatch(today, products);
    } catch (issue) {
      if (issue instanceof ChinaPlanningUnavailable) return <ZakupLegacyPage />;
      console.error("[ZAKUP_TRANSPORT_INPUTS]", issue);
      problem = run.sales_date_to && run.sales_date_to.slice(0,10) < new Date(Date.parse(today) - 4*86400000).toISOString().slice(0,10)
        ? "Сохранённый расчёт устарел. Обновите потребность после выгрузки продаж."
        : "Транспортный прогноз недоступен. Проверьте источники продаж и пересчитайте потребность.";
    }
  }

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
      {problem && <p role="alert" className="china-plan-panel">{problem}</p>}
      <div className="china-plan-workspace">
        <ChinaTransportPlanClient key={run?.id ?? "new"} today={today} runId={run?.id ?? null} plans={plans}
        seasonalCount={products.filter(p => p.seasonal).length}
        calculation={<>
          <div className="zakup-v2-action-controls">
            <ZakupCalculationInfo />
            {purchase>=2 && <ZakupCalculateButton />}
          </div>
          <div className="china-plan-freshness">
            <strong>Последний расчёт: {stamp(run?.calculated_at)}</strong>
            <span>Продажи: {stamp(run?.sales_date_from)} – {stamp(run?.sales_date_to)}</span>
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
