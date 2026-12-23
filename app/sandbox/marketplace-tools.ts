import { dayMs, localDay, maxDays, type Market } from "../../lib/order-heatmap";
import { priceDecision } from "../../lib/repricer-decision";
import type { HeatmapPreview } from "../order-heatmap/HeatmapChart";

// A local catalogue shared by both tools. No seller IDs or production prices.
const prefixes = { ozon: "OZ", wildberries: "WB", "yandex-market": "YM" };
const bases = { ozon: 100000, wildberries: 200000, "yandex-market": 300000 };

export function marketplaceDemo(market: Market) {
  const offers = [1200, 1800, 2400, 900].map((target, i) => ({
    sku: String(bases[market] + i + 1),
    offerId: prefixes[market] + "-00" + (i + 1),
    target, maxSellerPrice: target * 2,
  }));

  function measure(step: number) {
    return offers.map((offer, i) => {
      const scenario = (step + i) % 4;
      const buyerPrice = Math.round(offer.target * [.91, 1.02, .94, .97][scenario]);
      const sellerPrice = scenario === 2 ? null : scenario === 3 ? offer.maxSellerPrice : offer.target + 200;
      return {
        ...offer, buyerPrice, sellerPrice, ...priceDecision(offer, buyerPrice, sellerPrice),
        buyerColumn: market === "ozon" ? "С картой" : "Витрина",
        sellerColumn: "Ваша цена",
      };
    });
  }

  const heatmap: HeatmapPreview = {
    source: "Тестовые артикулы для поиска — " + offers.map(o => o.offerId).join(", ") + ". Можно также ввести SKU из репрайсера.",
    read({ from, to, zone, article }) {
      const offset = zone === "msk" ? 3 : 7;
      const hour = 3_600_000;
      const start = Date.parse(from + "T00:00:00Z") - offset * hour;
      const end = Date.parse(to + "T00:00:00Z") - offset * hour + dayMs;
      if (!(start < end) || end - start > maxDays * dayMs || to > localDay(Date.now(), offset)) {
        throw new Error("Проверьте период. Можно выбрать до 30 дней по сегодняшний день включительно.");
      }
      const item = offers.find(o => o.offerId === article.toUpperCase() || o.sku === article);
      if (article && !item) throw new Error("Артикул не найден. Выберите тестовый артикул из подсказки над графиком.");
      const series = () => ({
        hours: Array<number>(24).fill(0), cancelled: Array<number>(24).fill(0),
        cancellationTimes: [] as number[], undated: 0,
      });
      const overall = series(), selected = item ? series() : null;
      // Generate the same events for a given UTC hour across date ranges and time zones.
      for (let time = start; time < end; time += hour) {
        const h = new Date(time + offset * hour).getUTCHours();
        const shopHour = new Date(time + 3 * hour).getUTCHours();
        for (const offer of offers) {
          const seed = Math.abs(time / hour + Number(offer.sku) * 13);
          const count = seed % 4 + (shopHour >= 8 && shopHour <= 21 ? 2 + seed % 7 : 0);
          const cancelled = count > 0 && seed % 11 === 0;
          for (const data of selected && item === offer ? [overall, selected] : [overall]) {
            data.hours[h] += count;
            if (cancelled) {
              data.cancelled[h]++;
              data.cancellationTimes.push(time + (seed % 60) * 60_000);
            }
          }
        }
      }
      return { overall, selected };
    },
  };
  return { offers, measure, heatmap };
}
