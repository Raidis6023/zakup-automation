import PageHeader from "../../ui/PageHeader";
import CoverTabs from "../../marketplace-cover/CoverTabs";
import CoverTest from "../../marketplace-cover/CoverTest";

export default function MarketplaceCoverTestPage() {
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader variant="wildberries" title="Wildberries · А/Б тест" />
        <CoverTabs market="wildberries" active />
        <CoverTest market="wildberries" />
      </div>
    </main>
  );
}
