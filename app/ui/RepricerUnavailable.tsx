import PageHeader from "./PageHeader";

export default function RepricerUnavailable({ market }: { market: "wildberries" | "yandex-market" }) {
  const label = market === "wildberries" ? "Wildberries" : "Яндекс Маркет";
  return <main className="page workspace-ui"><div className="container">
    <PageHeader variant={market} title="Репрайсер" description={label} showThemeToggle={false} />
    <section className="section">
      <h2 className="section-title">Репрайсер пока не подключён</h2>
      <p>Автоматическое изменение цен для этой площадки ещё не реализовано.</p>
    </section>
  </div></main>;
}
