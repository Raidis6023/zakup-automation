import { finance } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import EnotImport from "./EnotImport";
import PageHeader from "../../../ui/PageHeader";
import MarketplaceCabinets from "../../../ui/MarketplaceCabinets";
import RatesEditorClient from "../RatesEditorClient";
import "../financier.css";
import "../../../components/finance/finance-workspace.css";
import "./finance-settings.css";
export const dynamic="force-dynamic";
export default async function FinanceSettings() {
  const editable=finance((await workScope()),"ozon",true);
  return <main className="ozf-page ozf-workspace-finance ozf-settings-page">
    <PageHeader variant="financier" title="Цена закупа, ТК Маяк и КМ" description="Закупочные цены, тарифы ТК Маяк и ответственные менеджеры для отчётов Ozon, Wildberries и Яндекс Маркета."
      actions={<MarketplaceCabinets market="ozon" />} />
    {editable && <EnotImport />}
    <RatesEditorClient />
  </main>;
}
