import FinanceWorkspace from "../../components/finance/FinanceWorkspace";
import PageHeader from "../../ui/PageHeader";
import MarketplaceCabinets from "../../ui/MarketplaceCabinets";
import FinancierClient from "./FinancierClient";
import "./financier.css";
import "./campaigns.css";
import "./ozon-finance-layout.css";
import "../../components/finance/finance-workspace.css";

export const dynamic = "force-dynamic";

export default function OzonFinancierPage() {
  return (
    <main className="ozf-page ozf-workspace-finance market-report ozf-ozon-finance">
      <PageHeader variant="financier" title="Финансы · Ozon" description="Финансовая аналитика, доходы и расходы по артикулам Ozon."
        actions={<MarketplaceCabinets market="ozon" />} />
      <FinanceWorkspace market="ozon"><FinancierClient /></FinanceWorkspace>
    </main>
  );
}
