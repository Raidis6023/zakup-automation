import Link from "next/link";

type Market = "ozon" | "wildberries" | "yandex-market";
type Section = "overview" | "heatmap" | "ab-test" | "repricer";

const sections = [
  ["overview", "Обзор"],
  ["heatmap", "Тепловая карта"],
  ["ab-test", "А/Б тест"],
  ["repricer", "Репрайсер"],
] as const;

export default function MarketplaceTabs({ market, active = "overview" }: { market: Market; active?: Section }) {
  return (
    <nav className="my-4 flex flex-wrap gap-2" aria-label="Разделы площадки">
      {sections.filter(([section]) => section !== "repricer" || market === "ozon").map(([section, label]) => (
        <Link key={section} href={"/" + market + (section === "overview" ? "" : "/" + section)}
          className={"rounded-md border border-current/20 px-3 py-2" + (section === active ? " font-semibold" : "")}
          aria-current={section === active ? "page" : undefined}>{label}</Link>
      ))}
    </nav>
  );
}
