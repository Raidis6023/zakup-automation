import PageHeader from "../../ui/PageHeader";
import MarketplaceTabs from "../../ui/MarketplaceTabs";
import CoverTest from "../../marketplace-cover/CoverTest";

export default function MarketplaceCoverTestPage() {
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader variant="ozon" title="Ozon · А/Б тест" />
        <MarketplaceTabs market="ozon" active="ab-test" />
        <CoverTest market="ozon" />
      </div>
    </main>
  );
}
