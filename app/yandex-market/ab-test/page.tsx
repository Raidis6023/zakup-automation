import PageHeader from "../../ui/PageHeader";
import MarketplaceTabs from "../../ui/MarketplaceTabs";
import CoverTest from "../../marketplace-cover/CoverTest";

export default function MarketplaceCoverTestPage() {
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader variant="yandex-market" title="Яндекс Маркет · А/Б тест" />
        <MarketplaceTabs market="yandex-market" active="ab-test" />
        <CoverTest market="yandex-market" />
      </div>
    </main>
  );
}
