import PageHeader from "../../../ui/PageHeader";
import MarketplaceCabinets from "../../../ui/MarketplaceCabinets";
import RatesEditorClient from "../RatesEditorClient";
import "../financier.css";
import "../../../components/finance/finance-workspace.css";
import "./finance-settings.css";
export const dynamic="force-dynamic";
export default function FinanceSettings() {
  return <main className="ozf-page ozf-workspace-finance ozf-settings-page">
    <PageHeader variant="financier" title="Цена закупа, ТК Маяк и КМ" description="Закупочные цены, тарифы ТК Маяк и ответственные менеджеры для финансовых отчётов Ozon."
      actions={<MarketplaceCabinets market="ozon" />} />
    <RatesEditorClient />
  </main>;
}
