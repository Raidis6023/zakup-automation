import type { FinanceMetric, FinancePoint } from "../components/finance/finance-series";
import type { Figures, Market, MarketReport, Period } from "./report";

export type Catalog = { modelCodes?:Record<string,string>; names: Record<string, string>; catalogIncomplete: boolean };
export type Snapshot = {
  key: string; period: Period; reports: MarketReport[]; points: FinancePoint[] | null;
  old?: Figures; partial?: boolean; chartUnavailable?: boolean; catalog: Catalog; attempt: number;
};
// Keep a complete table mounted during background refreshes of the same
// selection, never across a change of dates or marketplaces.
export function visibleReport(snapshot: Snapshot | undefined, key: string, period: Period, active: Market[]) {
  if (!snapshot || snapshot.key === key) return snapshot;
  if (snapshot.partial || snapshot.chartUnavailable || snapshot.period.from !== period.from ||
      snapshot.period.to !== period.to || snapshot.reports.length !== active.length) return undefined;
  return snapshot.reports.every((r,i) => r.market === active[i]) ? snapshot : undefined;
}
export type TableView = { abc: boolean; query: string; sort: { col: number; dir: number } };
export type ReportView = {
  snapshot: Snapshot; chartDay: string; selected: FinanceMetric[]; stack: boolean; table: TableView;
};

export function reportChartForDay(view: ReportView | undefined, day: string): Pick<ReportView, "selected" | "stack"> {
  return view?.chartDay === day
    ? { selected: view.selected, stack: view.stack }
    : { selected: ["revenue", "profit"], stack: false };
}

// One completed report in the client runtime. Do not serialize financial
// records into storage, server caches or a cross-tab channel.
let last: { scope: string; view: ReportView } | undefined;

export function readReportView(scope: string) {
  return scope && last?.scope === scope ? last.view : undefined;
}

export function saveReportView(scope: string, view: ReportView) {
  if (!scope || view.snapshot.partial || view.snapshot.chartUnavailable || !view.snapshot.reports.length) return;
  last = { scope, view };
}

export function clearReportView() {
  last = undefined;
}

export function invalidateReportView() { last = undefined; }
