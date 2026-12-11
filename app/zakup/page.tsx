import PageHeader from "../ui/PageHeader";
import { createAdminClient } from "@/lib/supabase/admin";
import { ChinaPlanningUnavailable, procurementDay, readChinaPlanProducts } from "@/lib/procurement/china-data";
import { recommendDispatch } from "@/lib/procurement/china-plan";
import ZakupLegacyPage from "./ZakupLegacyPage";
import ChinaTransportPlanClient from "./ChinaTransportPlanClient";
import ChinaPlanDisclosure from "./ChinaPlanDisclosure";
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
  own_stock_snapshot_date?: string;
  responsible_storage_snapshot_date?: string;
  ozon_stock_snapshot_date?: string;
  wb_stock_snapshot_at?: string;
  yandex_stock_snapshot_date?: string;
};

function stamp(value?: string) {
  if (!value) return "—";
  return new Date(value).toLocaleString("ru-RU", {
    timeZone: "Asia/Krasnoyarsk", dateStyle: "short", ...(value.includes("T") ? { timeStyle: "short" } : {}),
  });
}

export default async function ZakupPage() {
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
      problem = "Транспортный прогноз недоступен. Проверьте источники продаж и пересчитайте потребность.";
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
      <ChinaTransportPlanClient key={run?.id ?? "new"} today={today} runId={run?.id ?? null} plans={plans}
        calculation={<>
          <div className="zakup-v2-action-controls">
            <ZakupCalculationInfo />
            <ZakupCalculateButton />
          </div>
          <div className="china-plan-freshness">
            <strong>Последний расчёт: {stamp(run?.calculated_at)}</strong>
            <span>Продажи: {stamp(run?.sales_date_from)} – {stamp(run?.sales_date_to)}</span>
          </div>
        </>}
        snapshots={<ChinaPlanDisclosure label="Снимки остатков">
          <p>АВЕДЭКС {stamp(run?.own_stock_snapshot_date)} · ОХ {stamp(run?.responsible_storage_snapshot_date)} ·
            Ozon {stamp(run?.ozon_stock_snapshot_date)} · WB {stamp(run?.wb_stock_snapshot_at)} · Яндекс {stamp(run?.yandex_stock_snapshot_date)}</p>
        </ChinaPlanDisclosure>}
      />
      <ZakupProductsSectionClient skuCount={items.length}>
        <ZakupProductsTableClient items={stockItems} today={today} />
      </ZakupProductsSectionClient>
    </div>
  </main>;
}
