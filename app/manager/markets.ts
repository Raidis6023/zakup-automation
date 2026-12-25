import type { OzonFinanceReport, FinancialRow } from "../ozon/financier/FinancierDetailTable";
import type { WbFinanceReport } from "../wildberries/financier/WbFinancierClient";
import type { readFinance } from "../../lib/yandex/finance-cache";
import { wbDailyPoints } from "../components/finance/finance-series";
import { sum, total, type Amount, type Item, type MarketReport, type Market, type Period } from "./report";

type Ozon = OzonFinanceReport & { promotion_statement?:boolean; rows: (FinancialRow & { packing_expense?: Amount })[] };
type Yandex = NonNullable<Awaited<ReturnType<typeof readFinance>>> & { coverage_warning?: string };
const rubles = (amount: Amount) => amount == null ? null : amount / 100;
const expense = (amount: Amount) => amount == null ? null : Math.abs(amount);

function storage(details: { name: string; amount: number }[]) {
  const charges = details.filter(d => /хранени|размещени/i.test(d.name));
  return -charges.reduce((n, d) => n + d.amount, 0);
}

export function ozonReport(data: Ozon): MarketReport {
  const warnings: string[] = [];
  if (data.missing_days.length) warnings.push("Нет начислений за часть периода (" + data.missing_days.length + " дн.).");
  if(data.promotion_statement)warnings.push("Реклама распределена по отчёту Ozon за период. Дневная детализация из API может отличаться.");
  else if (!data.ads_covered) warnings.push("Не все расходы на рекламу подтверждены.");
  const items = data.rows.map((r): Item => {
    const details: Item["details"] = {
      "Начисления Ozon, ₽": r.ozon_amount, "Упаковка FBS, ₽": r.packing_expense ?? null,
      "Реклама Seller, ₽": r.advertising_amount, "Performance, ₽ (справочно)":r.performance_ad_expense, "В пути, шт.": r.in_transit,
      "Выручка с товарами в пути, ₽": r.transit_revenue, "Остатки МП": r.ozon_stock,
      "Остатки ОХ": r.ox_stock, "Остатки основной": r.main_stock, "Кросс-докинг, шт.": r.in_crossdock,
      "В пути из Китая": r.in_china,
    };
    for (const d of r.details) {
      if (d.is_reference) continue;
      const key = "Начисление · " + d.name + ", ₽";
      details[key] = Number(details[key] ?? 0) + d.amount;
    }
    return {
      ozonBasis:{unit_cost:r.unit_cost,mayak_unit:r.mayak_unit,basis:r.basis,allocated_seller_ppc:r.allocated_seller_ppc,packing_expense:r.packing_expense},
      market: "ozon", code: r.master_code, manager: r.manager, name: r.name, article: r.offer_id,
      revenue: r.revenue, profit: r.estimated_result, orders: r.order_count, buyouts: r.buyout_units,
      advertising: data.missing_days.length ? null : r.advertising_amount==null?null:-r.advertising_amount,
      storage: data.missing_days.length ? null : storage(r.details),
      cancellations: r.cancelled_units, cost: r.cogs, costUnit: r.unit_cost, mayak: r.mayak_expense,
      mayakUnit: r.mayak_unit, gaps: r.data_gaps, details,
    };
  });
  if(items.some(i=>i.profit===null))warnings.push("Часть реализаций или ставок не подтверждена. Доступна предварительная прибыль.");
  const totals = total(items);
  totals.profit = sum([totals.profit, data.unallocated_amount]);
  totals.storage = sum([totals.storage, storage(data.unallocated_details ?? [])]);
  const rawSpend=expense(data.advertising?.partial_performance_total ?? data.ads_partial_spend ?? null);
  const campaignSpend=rawSpend||data.ads_covered?rawSpend:null;
  totals.advertising = data.missing_days.length ? null : data.advertising?.finance_total==null?null:-data.advertising.finance_total;
  if (campaignSpend && !totals.advertising) warnings.push("Реклама ещё не отражена в начислениях Seller.");
  if (data.missing_days.length) totals.profit = null;
  return { market: "ozon", sharedExpenses:data.unallocated_details, items, totals, campaignSpend, adBasis:"Начисления Seller", incomparable:data.missing_days.length?["revenue","profit","advertising","buyouts"]:[], adjustment: data.unallocated_amount, warnings, daily: [] };
}

export function wbReport(data: WbFinanceReport): MarketReport {
  const warnings: string[] = [];
  if (data.finance_missing_days?.length) warnings.push("Нет отчёта за часть периода (" + data.finance_missing_days.length + " дн.).");
  if (data.ads.coverage !== "cached_complete") warnings.push(data.ad_allocation==="provisional"?"Распределение по товарам предварительное.":"Кампании загружены не за все дни.");
  if (data.allocation_version_saved===false) warnings.push("Не удалось записать версию распределения WB.");
  if (data.storage?.coverage !== "cached_complete") warnings.push("Хранение загружено не за все дни.");
  if (data.pending_allocation?.advertising || data.pending_allocation?.storage) warnings.push("Часть расходов ожидает распределения.");
  const items = data.rows.filter(r => r.nm_id !== "unallocated").map((r): Item => ({
    market: "wb", code: r.master_code, manager: "—", name: r.name, article: r.article || r.nm_id,
    revenue: r.gross_retail, profit: r.preliminary_result, orders: data.orders?.coverage === "not_loaded" ? null : r.order_count,
    buyouts: r.buyouts, advertising: r.allocated_ad, storage: r.allocated_storage, cancellations: r.cancel_count,
    cost: r.cogs, costUnit: r.cost_rub, mayak: r.mayak_expense, mayakUnit: r.mayak_rub, gaps: r.missing_rates,
    details: {
      "Артикул ВБ": r.nm_id, "Распределение рекламы": data.ad_allocation==="provisional"?"Предварительное":data.ad_allocation==="confirmed"?"После сверки":"Ожидает данных", "Продажи, шт.": r.sales_units, "Возвраты, шт.": r.return_units,
      "Реализация, ₽": r.realization, "К перечислению, ₽": r.to_transfer, "Логистика, ₽": r.delivery,
      "Приёмка, ₽": r.acceptance, "Штрафы, ₽": r.penalty, "Удержания, ₽": r.deduction,
      "Хранение в отчёте, ₽": r.storage_in_report, "Хранение по артикулу, ₽": r.external_storage,
    },
  }));
  const totals = total(items);
  totals.profit = data.finance_missing_days?.length ? null : sum([totals.profit, data.unallocated_financial]);
  if (data.orders) totals.orders = data.orders.coverage === "not_loaded" ? null : data.orders.rows;
  totals.advertising=data.advertising_booked===undefined
    ? (data.ads.coverage==="cached_complete" ? data.attributed?.advertising ?? totals.advertising : null)
    : data.advertising_booked;
  const incomparable:NonNullable<MarketReport["incomparable"]>=[];
  if(data.finance_missing_days?.length) incomparable.push("revenue","buyouts","profit","advertising");
  if(data.orders?.coverage!=="cached_complete") incomparable.push("orders");
  if(data.ads.coverage!=="cached_complete" || data.storage?.coverage!=="cached_complete") incomparable.push("profit");
  return { market:"wb",items,totals,adjustment:data.unallocated_financial,warnings,incomparable,
    campaignSpend:sum(data.ads.items.map(a=>a.spend))??(data.ads.coverage==="cached_complete"?0:null),adBasis:"Удержания WB",pendingAds:data.pending_allocation?.advertising,
    allocation:data.ad_allocation,
    daily:wbDailyPoints(data.daily,data.ads.items) };
}

export function yandexReport(data: Yandex): MarketReport {
  const warnings: string[] = [];
  if(data.legacyDeliveries)warnings.push("Без подтверждённой даты доставки · "+data.legacyDeliveries+" строк. По ним временно используется дата заказа.");
  const inTransit={
    units:sum(data.rows.map(r=>r.inTransit??null)),
    value:sum(data.rows.map(r=>r.transitRevenue==null?null:rubles(r.transitRevenue-r.income))),
  };
  if (data.coverage_warning) warnings.push(data.coverage_warning);
  if (data.advertisingPartial.total || data.advertisingPartial.article) warnings.push("Часть рекламы не подтверждена.");
  const items = data.rows.map((r): Item => ({
    market: "yandex", code: r.master_code, manager: r.manager, name: r.name, article: r.article,
    revenue: rubles(r.income), profit: rubles(r.result), dailyProfit: rubles(r.knownDaily??null), orders: r.orders, buyouts: r.buyouts,
    advertising: data.advertisingPartial.article && !r.advertising ? null : rubles(r.advertising),
    storage: rubles(r.storage), cancellations: r.cancelledTotal, cost: rubles(r.cogs), costUnit: rubles(r.unitCost),
    mayak: rubles(r.mayak), mayakUnit: rubles(r.mayakUnit), gaps: r.dataGaps,
    details: {
      "Упаковка FBS, ₽": rubles(r.packing), "В пути, шт.": r.inTransit,
      "Выручка с товарами в пути, ₽": rubles(r.transitRevenue),
      ...Object.fromEntries(Object.entries(r.expenses).map(([name, amount]) => ["Услуга · " + name + ", ₽", rubles(amount)])),
    },
  }));
  const t = data.totals;
  const totals = {
    profit: rubles(t.result), revenue: rubles(t.income), orders: t.orders, buyouts: t.buyouts,
    advertising: data.advertisingPartial.total && !t.advertising ? null : rubles(t.advertising),
    storage: rubles(t.storage),
  };
  const daily = data.daily.map(d => {
    const c = d.composition;
    const v = {
      orders: d.orders, buyouts: d.buyouts, revenue: rubles(d.income), profit: rubles(d.result),
      marketplace: rubles(c?.marketplace ?? null), inbound: rubles(c?.inbound ?? null), advertising: rubles(d.advertising),
    };
    return { day: d.day, v, provisional: d.compositionPartial,
      composition: c ? { ...v, revenue: rubles(c.income), profit: rubles(c.profit), advertising: rubles(c.advertising) } : undefined };
  });
  return { market: "yandex", items, totals, warnings, daily, inTransit, legacyDeliveries:data.legacyDeliveries, deliveryGaps:data.deliveryGaps, adBasis:"По дате услуги", incomparable:data.advertisingPartial.total?["advertising","profit"]:[], adjustment: -t.common / 100 };
}

export async function loadReport(market: Market, range: Period, signal?: AbortSignal): Promise<MarketReport> {
  const url = "/api/agents/" + market + "-finance?" + new URLSearchParams(range);
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.headers.get("content-type")?.includes("application/json")) throw Error("Проверьте вход в ПАНДУ.");
  const data = await response.json();
  if (!response.ok || data.ok === false) throw Error(data.error || "Не удалось получить отчёт.");
  if (data.from !== range.from || data.to !== range.to || data.partial_coverage) {
    throw Error(data.coverage_warning || "Период отчёта отличается от запрошенного.");
  }
  const report = market === "ozon" ? ozonReport(data) : market === "wb" ? wbReport(data) : yandexReport(data);
  if (!report.items.length) report.warnings.push("За выбранный период нет строк.");
  if (report.items.some(item => item.profit == null)) report.warnings.push("Не по всем товарам рассчитана прибыль.");
  return report;
}
