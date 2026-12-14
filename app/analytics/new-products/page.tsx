import PageHeader from "@/app/ui/PageHeader";
import UnitEconomicsPilotClient from "@/app/unit-economics/UnitEconomicsPilotClient";
import "@/app/unit-economics/unit-economics.css";
import "@/app/unit-economics/unit-economics-pilot.css";

export default function NewProductsPage() {
  return <main className="unit-page workspace-ui">
    <PageHeader title="Новые товары" description="Предварительный расчёт юнит-экономики по маркетплейсам."/>
    <div className="unit-version-root"><UnitEconomicsPilotClient/></div>
  </main>;
}
