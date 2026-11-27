import Link from "next/link";
import PageHeader from "../ui/PageHeader";
import HeatmapChart from "./HeatmapChart";
import { localDay, shiftDay, type Market } from "@/lib/order-heatmap";
import styles from "./heatmap.module.css";

const config = {
  ozon: { name: "Ozon", label: "Заказы", article: "Артикул продавца или SKU Ozon",
    source: "FBO и FBS. Час определяется по созданию первого найденного отправления с этим товаром. Разделённые отправления считаются один раз по ID заказа." },
  wildberries: { name: "Wildberries", label: "Заказано, шт.", article: "Артикул WB (nmID) или буквенный артикул продавца",
    source: "Сохранённые в «ПАНДЕ» заказы FBW. Одна запись WB соответствует одной заказанной единице товара. История зависит от загрузок Wildberries." },
  "yandex-market": { name: "Яндекс Маркет", label: "Заказы", article: "Артикул продавца (SKU)",
    source: "Время оформления покупателем. Заказ с несколькими единицами выбранного товара считается один раз." },
} satisfies Record<Market, { name: string; label: string; article: string; source: string }>;

export function HeatmapTabs({ market, active = false }: { market: Market; active?: boolean }) {
  return (
    <nav className={styles.tabs} aria-label={"Разделы " + config[market].name}>
      <Link href={"/" + market} aria-current={!active ? "page" : undefined}>Обзор</Link>
      <Link href={"/" + market + "/heatmap"} aria-current={active ? "page" : undefined}>Тепловая карта</Link>
    </nav>
  );
}

export default function HeatmapPage({ market }: { market: Market }) {
  const { name, label, article, source } = config[market];
  const today = localDay(Date.now(), 7);
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader title="Тепловая карта" description={name + " · Заказы по часам суток"} />
        <HeatmapTabs market={market} active />
        <HeatmapChart market={market} label={label} articleLabel={article} source={source}
          from={shiftDay(today, -7)} to={shiftDay(today, -1)} />
      </div>
    </main>
  );
}
