import type { FinanceMetric, FinancePoint } from "../components/finance/finance-series";
import type { Figures, MarketReport, Period } from "./report";

export type Catalog = { modelCodes?:Record<string,string>; names: Record<string, string>; catalogIncomplete: boolean };
export type Snapshot = {
  key: string; period: Period; reports: MarketReport[]; points: FinancePoint[] | null;
  old?: Figures; partial?: boolean; catalog: Catalog; attempt: number;
};
export type TableView = { abc: boolean; query: string; sort: { col: number; dir: number } };
export type ReportView = {
  snapshot: Snapshot; selected: FinanceMetric[]; stack: boolean; table: TableView;
};

// One completed report in the client runtime. Do not serialize financial
// records into storage, server caches or a cross-tab channel.
let last: { scope: string; view: ReportView } | undefined;

export function readReportView(scope: string) {
  return scope && last?.scope === scope ? last.view : undefined;
}

export function saveReportView(scope: string, view: ReportView) {
  if (!scope || view.snapshot.partial || !view.snapshot.reports.length) return;
  last = { scope, view };
}

export function clearReportView() {
  last = undefined;
}

export function invalidateReportView() { last = undefined; }
