import { useEffect, useMemo, useRef, useState } from "react";
import { METRIC_IDS, type MetricId } from "./home-marketplace-layout";
import { loadReport } from "./manager/markets";
import {
  markets, periodError, reportSummary, shift,
  type Market, type MarketReport, type Period,
} from "./manager/report";

export type PeriodMap = Record<MetricId, Period>;
const sources: Record<MetricId, readonly Market[]> = {
  all: markets, ozon: ["ozon"], wildberries: ["wb"], "yandex-market": ["yandex"],
};

export function initialPeriods(yesterday: string, saved?: Partial<PeriodMap>): PeriodMap {
  const fallback = { from: shift(yesterday, -6), to: yesterday };
  const validDay = (v: unknown): v is string => typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && shift(v, 0) === v;
  return Object.fromEntries(METRIC_IDS.map(id => {
    const range = saved?.[id];
    return [id, range && validDay(range.from) && validDay(range.to) && !periodError(range, yesterday)
      ? { from: range.from, to: range.to } : fallback];
  })) as PeriodMap;
}

type Query = { market: Market; period: Period };
type Result = MarketReport | "failed";
const key = (market: Market, period: Period) => [market, period.from, period.to].join(":");

export function requestsFor(periods: PeriodMap, yesterday: string) {
  const needed = new Map<string, Query>();
  for (const id of METRIC_IDS) {
    const period = periods[id];
    if (periodError(period, yesterday)) continue;
    for (const market of sources[id]) needed.set(key(market, period), { market, period });
  }
  return needed;
}

export function cardSummary(id: MetricId, period: Period, results: Map<string, Result>) {
  const reports: MarketReport[] = [];
  for (const market of sources[id]) {
    const report = results.get(key(market, period));
    if (report === "failed") return "failed";
    if (report) reports.push(report);
  }
  // Never publish a two-market sum as the result for all three.
  if (reports.length !== sources[id].length) return "loading";
  const { figures, coverage } = reportSummary(reports);
  return {
    revenue: figures.revenue,
    profit: figures.profit ?? coverage.partial,
    note: figures.profit != null ? "" : coverage.partial != null ? "Предварительно" : "Неполные данные",
  };
}

export function useHomeReports(periods: PeriodMap | null, yesterday: string) {
  const [results, setResults] = useState(new Map<string, Result>());
  const pending = useRef(new Map<string, AbortController>());
  const needed = useMemo(() => periods ? requestsFor(periods, yesterday) : new Map<string, Query>(),
    [periods, yesterday]);

  useEffect(() => {
    const controllers = pending.current;
    return () => {
      controllers.forEach(controller => controller.abort());
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    const controllers = pending.current;
    for (const [k, controller] of controllers) {
      if (!needed.has(k)) {
        controller.abort();
        controllers.delete(k);
      }
    }
    if ([...results.keys()].some(k => !needed.has(k))) {
      setResults(current => new Map([...current].filter(([k]) => needed.has(k))));
    }
    const timer = setTimeout(() => {
      for (const [k, { market, period }] of needed) {
        if (results.has(k) || controllers.has(k)) continue;
        const controller = new AbortController();
        controllers.set(k, controller);
        loadReport(market, period, controller.signal).catch(() => "failed" as const).then(result => {
          if (controller.signal.aborted) return;
          controllers.delete(k);
          setResults(current => new Map(current).set(k, result));
        });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [needed, results]);

  const summaries = useMemo(() => new Map(METRIC_IDS.map(id =>
    [id, periods ? cardSummary(id, periods[id], results) : "loading" as const]
  )), [periods, results]);
  function retry() {
    setResults(current => new Map([...current].filter(([, value]) => value !== "failed")));
  }
  return { summaries, retry };
}
