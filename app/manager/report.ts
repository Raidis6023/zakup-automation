import type { FinancePoint, Values } from "../components/finance/finance-series";

export const markets = ["ozon", "wb", "yandex"] as const;
export type Market = (typeof markets)[number];
export const labels = { ozon: "Озон", wb: "ВБ", yandex: "Яндекс Маркет" };
export type Period = { from: string; to: string };
export type Amount = number | null;
export type Rank = "A" | "B" | "C";
export type Figures = Record<"profit" | "revenue" | "advertising" | "storage" | "orders" | "buyouts", Amount>;
export type Item = Figures & {
  ozonBasis?:import("../../lib/ozon/profit-formulas").ProfitInput;
  dailyProfit?: Amount; market: Market; modelCode?:string; code: string | null; article: string; name: string | null; manager: string;
  cancellations: Amount; cost: Amount; costUnit: Amount; mayak: Amount; mayakUnit: Amount;
  gaps: string[]; details: Record<string, number | string | null>;
};
export type MarketReport = {
  sharedExpenses?:{name:string;amount:number}[];
  market: Market; items: Item[]; totals: Figures; adjustment: number; warnings: string[];
  daily: FinancePoint[]; campaignSpend?: Amount; adBasis?: string; allocation?: string; pendingAds?: Amount;
  inTransit?: {units: Amount; value: Amount}; legacyDeliveries?:number;
  deliveryGaps?:import("../../lib/yandex/report-evidence").DeliveryGap[];
  incomparable?: (keyof Figures)[];
};
export type Product = Figures & {
  id: string; code: string; name: string; managers: Record<Market, string>;
  ranks: Partial<Record<Market, Rank>>; articles: string[];
};

export const shift = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
export const dayCount = ({ from, to }: Period) => (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
export function periodError(period: Period, yesterday: string) {
  const { from, to } = period;
  if (!from || !to || from > to || to > yesterday) return "Проверьте даты отчёта.";
  return dayCount(period) > 366 ? "Выберите не более 366 дней." : "";
}
export const previous = (range: Period) => ({ from: shift(range.from, -dayCount(range)), to: shift(range.from, -1) });
export const ratio = (value: Amount, revenue: Amount) =>
  value == null || revenue == null || revenue <= 0 ? null : value / revenue;

// Never coerce an absent amount to zero. Round each marketplace amount to kopecks before summing.
export function sum(values: Amount[]): Amount {
  if (!values.length || values.some(v => v == null || !Number.isFinite(v))) return null;
  return values.reduce<number>((s, v) => s + Math.round(v! * 100), 0) / 100;
}

export function total(rows: Figures[]): Figures {
  const read = (key: keyof Figures) => sum(rows.map(row => row[key]));
  return {
    profit: read("profit"), revenue: read("revenue"), advertising: read("advertising"),
    storage: read("storage"), orders: read("orders"), buyouts: read("buyouts"),
  };
}

// A transfer out of the common Seller pool still counts when a SKU's
// profit is unknown. Do not turn missing COGS into a zero-price sale.
export function pendingOzonAdvertising(items:Item[]){
  return items.reduce((n,i)=>n+(i.market==="ozon"&&i.profit==null
    ?Math.round((i.ozonBasis?.allocated_seller_ppc??0)*100):0),0)/100;
}
export function profitCoverage(reports:MarketReport[]) {
  const items=reports.flatMap(r=>r.items);
  const known=items.filter(x=>x.profit!=null);
  // Each common adjustment belongs to exactly one report. Do not manufacture
  // results for markets with no calculable lines or missing financial dates.
  const value=(i:Item)=>i.profit??(i.market==="yandex"?i.dailyProfit??null:null);
  const partial=reports.some(r=>!r.items.some(i=>value(i)!=null) || r.incomparable?.includes("revenue"))
    ? null : sum([...items.map(value).filter(v=>v!=null),...reports.map(r=>r.adjustment),pendingOzonAdvertising(items)]);
  return {known:known.length,count:items.length,partial};
}
export function reportSummary(reports: MarketReport[]) {
  return { figures: total(reports.map(r => r.totals)), coverage: profitCoverage(reports) };
}
export function comparable(current: MarketReport[], previous: MarketReport[]){
  const totals=total(previous.map(r=>r.totals));
  for(const report of [...current,...previous]){
    for(const k of report.incomparable??[])totals[k]=null;
  }
  return totals;
}

export function identity(item: Item) {
  const code = item.modelCode || item.code?.trim();
  // Unlinked offers are distinct even when their article strings coincide on two marketplaces.
  const offer = item.market === "wb" ? item.details["Артикул ВБ"] || item.article : item.article;
  return code ? "enot:" + code : item.market + ":" + offer;
}

export function products(reports: MarketReport[], catalog: Record<string, string>) {
  const groups = new Map<string, Item[]>();
  for (const { items } of reports) for (const item of items) {
    const key = identity(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const revenues = new Map<Market, { row: Product; cents: number }[]>();
  const rows: Product[] = [];
  for (const [id, items] of groups) {
    const code = items[0].modelCode || items[0].code?.trim() || "";
    const ozon = items.find(item => item.market === "ozon" && item.name);
    const name = (items.some(i=>i.modelCode) && catalog[code]) || ozon?.name || (Object.hasOwn(catalog, code) && catalog[code]) || items[0].name || items[0].article;
    const row: Product = {
      ...total(items), id, code, name, managers: { ozon: "", wb: "", yandex: "" },
      ranks: {}, articles: items.map(item => item.article),
    };
    rows.push(row);
    for (const market of markets) {
      const offers = items.filter(item => item.market === market);
      row.managers[market] = [...new Set(offers.map(item => item.manager).filter(Boolean))].join(", ");
      const revenue = sum(offers.map(item => item.revenue));
      if (revenue == null || revenue <= 0) continue;
      if (!revenues.has(market)) revenues.set(market, []);
      revenues.get(market)!.push({ row, cents: Math.round(100 * revenue) });
    }
  }
  // Rank before search/sort. Each marketplace has its own 80/95% thresholds.
  for (const [market, entries] of revenues) {
    entries.sort((a, b) => b.cents - a.cents || a.row.id.localeCompare(b.row.id));
    const turnover = entries.reduce((s, e) => s + e.cents, 0);
    let running = 0;
    for (const { row, cents } of entries) {
      row.ranks[market] = running < turnover * .8 ? "A" : running < turnover * .95 ? "B" : "C";
      running += cents;
    }
  }
  return rows;
}

function combine(points: (FinancePoint | undefined)[], structure: boolean): Values {
  const read = (k: keyof Values) => sum(points.map(p =>
    (structure ? p?.composition ?? p?.v : p?.v)?.[k] ?? null));
  return {
    profit: read("profit"), revenue: read("revenue"), advertising: read("advertising"),
    orders: read("orders"), buyouts: read("buyouts"), inbound: read("inbound"), marketplace: read("marketplace"),
  };
}

export function byDay(series: FinancePoint[][], period: Period): FinancePoint[] {
  const maps = series.map(points => new Map(points.map(point => [point.day, point])));
  return Array.from({ length: dayCount(period) }, (_, index) => {
    const day = shift(period.from, index);
    const points = maps.map(map => map.get(day));
    return {
      day, partialProfit: points.some(p=>p?.partialProfit), v: combine(points, false), composition: combine(points, true),
      provisional: points.some(p => !p || p.provisional || p.adUnconfirmed),
    };
  });
}
