import MarketplaceCabinets from "../ui/MarketplaceCabinets";
import PageHeader from "../ui/PageHeader";
import HeatmapChart, { type HeatmapPreview } from "./HeatmapChart";
import { localDay, shiftDay, type Market } from "@/lib/order-heatmap";

const config = {
  ozon: { name: "Ozon", label: "Заказы", article: "Артикул продавца или SKU Ozon",
    source: "FBO и FBS. Заказы считаются по ID, отмены — по отправлениям с известным временем. История отмен Ozon ограничена найденными отправлениями." },
  wildberries: { name: "Wildberries", label: "Заказано, шт.", article: "Артикул WB (nmID) или буквенный артикул продавца",
    source: "Сохранённые в «ПАНДЕ» заказы FBW. Одна запись WB соответствует одной заказанной единице товара. История зависит от загрузок Wildberries." },
  "yandex-market": { name: "Яндекс Маркет", label: "Заказы", article: "Артикул продавца (SKU)",
    source: "Время оформления покупателем. Заказ с несколькими единицами выбранного товара считается один раз." },
} satisfies Record<Market, { name: string; label: string; article: string; source: string }>;

export default function HeatmapPage({ market, preview }: { market: Market; preview?: HeatmapPreview }) {
  const { name, label, article, source } = config[market];
  const today = localDay(Date.now(), 7);
  return (
    <main className="page workspace-ui">
      <div className="container">
        <PageHeader title="Тепловая карта" description={name + " · Заказы по часам суток"}
          actions={market !== "yandex-market" && <MarketplaceCabinets market={market} />} />
        <HeatmapChart market={market} label={label} articleLabel={article} source={preview?.source ?? source} preview={preview}
          from={shiftDay(today, -7)} to={shiftDay(today, -1)} />
      </div>
    </main>
  );
}
