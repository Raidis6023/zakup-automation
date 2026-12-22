import { marketLevel } from "@/lib/workspace/policy";
import {workScope} from "@/lib/workspace/server";
import PageHeader from "../../ui/PageHeader";
import MarketplaceSuppliesPanel from "../../MarketplaceSuppliesPanel";
import OzonFboSupplyClient from "../OzonFboSupplyClient";
import { getLatestReplenishmentRun, type ReplenishmentRun } from "../replenishment-data";
import "../ozon-reference.css";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function OzonSuppliesPage() {
  const create=marketLevel(await workScope(),"ozon","supplies")===2;
  let run: ReplenishmentRun | null = null;
  let error = false;
  try { if(create) run = await getLatestReplenishmentRun(); } catch { error = true; }

  return <main className="page ozon-reference-page"><div className="container">
    <PageHeader variant="ozon" title="Поставки FBO" description="Формирование и управление поставками Ozon." />
    {error && <section className="section ozon-error-section" role="alert">
      <div className="ozon-error-title">Не удалось загрузить расчёт потребности FBO</div>
      <p>Обновите страницу и повторите попытку.</p>
    </section>}
    {create && <OzonFboSupplyClient calculationRunId={run?.id ?? null} calculationCreatedAt={run?.created_at ?? null}
      pairsWithNeed={Number(run?.pairs_with_need ?? 0)} totalNeedUnits={Number(run?.total_need_units ?? 0)} />}
    <MarketplaceSuppliesPanel marketplace="ozon" endpoint="/api/ozon/supplies" title="Поставки Ozon" />
  </div></main>;
}
