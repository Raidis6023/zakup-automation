import PageHeader from "../../ui/PageHeader";
import { publicMarketplacePath } from "../../ui/marketplace-navigation";
import MarketplaceSuppliesPanel from "../../MarketplaceSuppliesPanel";
import "../wb-reference.css";
import "../wb-reference-top.css";
export const dynamic = "force-dynamic";
export default function WbSuppliesPage() {
  return <main className="page wb-reference-page workspace-ui"><div className="container">
    <PageHeader variant="wildberries" title="Поставки FBW" description="Формирование и управление поставками Wildberries." />
    <MarketplaceSuppliesPanel marketplace="wildberries" endpoint="/api/wb/supplies" title="Поставки Wildberries"
      headerLink={{ href: publicMarketplacePath("/wildberries/fbw-supplies"), label: "Сформировать поставку" }} />
  </div></main>;
}
