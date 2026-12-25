import MarketplaceCabinets from "../../ui/MarketplaceCabinets";
import FinanceWorkspace from "../../components/finance/FinanceWorkspace";
import PageHeader from "../../ui/PageHeader";
import WbFinancierClient from "./WbFinancierClient";
import "../../ozon/financier/financier.css";
import "../../components/finance/finance-workspace.css";

export const dynamic = "force-dynamic";

export default function WildberriesFinancierPage() {
  return (
    <main className="ozf-page ozf-workspace-finance market-report">
      <PageHeader
        variant="financier"
        actions={<MarketplaceCabinets market="wildberries" />}
        title="Финансы · Wildberries"
        description="Доходы, расходы и детализация по артикулам. Прибыль появится после загрузки справочников."
      />
      <div className="ozf-toolbar">
        <span className="ozf-guard">Режим аудита · без изменений в WB</span>
      </div>
      <FinanceWorkspace market="wb"><WbFinancierClient /></FinanceWorkspace>
    </main>
  );
}
