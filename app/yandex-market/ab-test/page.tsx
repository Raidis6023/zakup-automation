import PageHeader from "../../ui/PageHeader";
import CoverTabs from "../../marketplace-cover/CoverTabs";
import CoverTest from "../../marketplace-cover/CoverTest";

export default function MarketplaceCoverTestPage() {
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader variant="yandex-market" title="Яндекс Маркет · А/Б тест" />
        <CoverTabs market="yandex-market" active />
        <CoverTest market="yandex-market" />
      </div>
    </main>
  );
}
