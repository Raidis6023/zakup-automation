export const markets = [
  { id: "ozon", label: "Ozon" },
  { id: "wildberries", label: "Wildberries" },
  { id: "yandex_market", label: "Яндекс Маркет" },
] as const;
export type Market = typeof markets[number]["id"];
export const localStatuses = ["Активный", "Неактивный", "Выводится из продажи", "В пути"] as const;
export const globalFlags = ["FBS", "Сезонный"] as const;
export type LocalStatus = typeof localStatuses[number];
export type GlobalFlag = typeof globalFlags[number];
export type CatalogArticle = {
  procurementOnly?: boolean;
  supply?: { source: string; version: string | null };
  marketplace: Market | "warehouse"; item: string; enot: string | null;
  sku: string | null; article: string; name: string | null; photo: string | null;
  status: LocalStatus; flags: GlobalFlag[];
};
export type Metrics = { item: string; revenue: number | null; purchases: number | null };
export type MarketPeriod = { rows: Metrics[]; revenueDays: number; purchaseDays: number; unavailable?: boolean };
export type PeriodMetrics = Record<Market, MarketPeriod>;

const dayMs = 86_400_000;
export function isSkuDate(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day;
}
export function skuDay(iso: string, delta: number) {
  return new Date(Date.parse(iso) + delta * dayMs).toISOString().slice(0, 10);
}
export function periodDays(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / dayMs + 1;
}
export function krasnoyarskToday() {
  const local = new Date(Date.now() + 7 * 3600000);
  return local.toISOString().slice(0, 10);
}
