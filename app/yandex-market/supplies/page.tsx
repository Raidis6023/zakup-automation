import {workScope} from "@/lib/workspace/server";
import PageHeader from "../../ui/PageHeader";
import MarketplaceSuppliesPanel from "../../MarketplaceSuppliesPanel";
import YandexEligibilityPrecheck from "../YandexEligibilityPrecheck";
import YandexFbySupplyPlanner from "../YandexFbySupplyPlanner";
import "../yandex-reference-top.css";
export const dynamic = "force-dynamic";
export default async function YandexSuppliesPage() {
  const create=(await workScope()).role==="procurement";
  return <main className="page yandex-reference-page"><div className="container">
    <PageHeader variant="yandex-market" title="Поставки FBY" description="Формирование и управление поставками Яндекс Маркета." />
    {create && <><YandexEligibilityPrecheck />
    <YandexFbySupplyPlanner /></>}
    <MarketplaceSuppliesPanel marketplace="yandex" endpoint="/api/yandex/supplies" title="Поставки Яндекс Маркета" />
  </div></main>;
}
