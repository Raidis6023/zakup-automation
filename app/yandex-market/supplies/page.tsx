import PageHeader from "../../ui/PageHeader";
import MarketplaceSuppliesPanel from "../../MarketplaceSuppliesPanel";
import YandexEligibilityPrecheck from "../YandexEligibilityPrecheck";
import YandexFbySupplyPlanner from "../YandexFbySupplyPlanner";
import "../yandex-reference-top.css";
export const dynamic = "force-dynamic";
export default function YandexSuppliesPage() {
  return <main className="page yandex-reference-page"><div className="container">
    <PageHeader variant="yandex-market" title="Поставки FBY" description="Формирование и управление поставками Яндекс Маркета." />
    <YandexEligibilityPrecheck />
    <YandexFbySupplyPlanner />
    <MarketplaceSuppliesPanel marketplace="yandex" endpoint="/api/yandex/supplies" title="Поставки Яндекс Маркета" />
  </div></main>;
}
