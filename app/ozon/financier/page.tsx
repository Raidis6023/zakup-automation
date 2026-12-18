import FinanceWorkspace from "../../components/finance/FinanceWorkspace";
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
      <PageHeader variant="financier" title="ИИ-финансист Ozon" description="Финансовая аналитика, доходы и расходы по артикулам Ozon."
        actions={<Link href={publicMarketplacePath("/ozon/financier/settings")} className="ozf-btn"
          title="Цена закупа, ТК Маяк, КМ и импорт Excel">Настройки</Link>} />
      <FinanceWorkspace market="ozon"><FinancierClient /></FinanceWorkspace>
    </main>
  );
}
