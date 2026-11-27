import PageHeader from "../../ui/PageHeader";
import MarketplaceTabs from "../../ui/MarketplaceTabs";
import CoverTest from "../../marketplace-cover/CoverTest";

export default function MarketplaceCoverTestPage() {
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader variant="wildberries" title="Wildberries · А/Б тест" />
        <MarketplaceTabs market="wildberries" active="ab-test" />
        <CoverTest market="wildberries" />
      </div>
    </main>
  );
}
