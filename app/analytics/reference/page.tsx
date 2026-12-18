import PageHeader from "@/app/ui/PageHeader";
import TariffTablesClient from "@/app/unit-economics/TariffTablesClient";
import "@/app/unit-economics/unit-economics.css";

export default async function AnalyticsReferencePage({searchParams}: {
  searchParams: Promise<{tab?: string}>;
}) {
  const {tab} = await searchParams;
  return <main className="unit-page workspace-ui tariff-reference">
    <PageHeader title="Справочник" description="Комиссии, логистика и тарифы маркетплейсов."/>
    <TariffTablesClient initialKind={tab === "logistics" ? "logistics" : "commissions"}/>
  </main>;
}
