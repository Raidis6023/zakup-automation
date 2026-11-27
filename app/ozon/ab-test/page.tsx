import PageHeader from "../../ui/PageHeader";
import CoverTabs from "../../marketplace-cover/CoverTabs";
import CoverTest from "../../marketplace-cover/CoverTest";

export default function MarketplaceCoverTestPage() {
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader variant="ozon" title="Ozon · А/Б тест" />
        <CoverTabs market="ozon" active />
        <CoverTest market="ozon" />
      </div>
    </main>
  );
}
