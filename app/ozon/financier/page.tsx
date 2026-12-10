import PageHeader from "../../ui/PageHeader";
import Link from "next/link";
import { publicMarketplacePath } from "../../ui/marketplace-navigation";
import FinancierClient from "./FinancierClient";
import "./financier.css";
import "./campaigns.css";
import "./ozon-finance-layout.css";
import "../../components/finance/finance-workspace.css";

export const dynamic = "force-dynamic";

export default function OzonFinancierPage() {
  return (
    <main className="ozf-page ozf-workspace-finance ozf-ozon-finance">
      <PageHeader variant="financier" title="ИИ-финансист Ozon" description="Финансовая аналитика, доходы и расходы по артикулам Ozon." />
      <div className="ozf-toolbar"><Link href={publicMarketplacePath("/ozon/financier/settings")} className="ozf-btn">Настройки: цена закупа, ТК Маяк, КМ и импорт Excel</Link></div>
      <FinancierClient />
    </main>
  );
}
