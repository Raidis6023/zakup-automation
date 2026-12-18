"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { DateField } from "../ui/WorkspaceDateFields";
import { dailyChanges, type FinanceMetric, type FinancePoint } from "../components/finance/finance-series";
import { prepareFinanceSeries } from "../components/finance/finance-series-cache";
import { loadReport } from "./markets";
import { markets, labels, byDay, dayCount, shift, previous, total, products, type Market, type MarketReport, type Period } from "./report";
import Chart, { metrics } from "./Chart";
import Products from "./Products";

type Props = { names: Record<string, string>; yesterday: string; catalogIncomplete: boolean };
type Snapshot = {
  key: string; period: Period; reports: MarketReport[]; points: FinancePoint[] | null;
  old?: ReturnType<typeof total>;
  partial?: boolean;
};

async function dailyOzon({ from, to }: Period, signal: AbortSignal, attempt: number) {
  const points: FinancePoint[] = [];
  for (let start = from; start <= to; start = shift(start, 7)) {
    signal.throwIfAborted();
    const end = shift(start, 6);
    const days = await prepareFinanceSeries("ozon", start, end < to ? end : to, "manager-" + attempt);
    points.push(...dailyChanges(days, "ozon"));
  }
  return points;
}
const names = { ozon: "Ozon", wb: "Wildberries", yandex: "Яндекс Маркет" };
function toggle(active: Market[], market: Market) {
  return markets.filter(m => m === market ? !active.includes(m) : active.includes(m));
}
function change(value: number | null, base: number | null | undefined) {
  if (value == null || !base) return "Нет сравнения";
  const delta = (value - base) / Math.abs(base);
  return delta.toLocaleString("ru-RU", { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 1 }) + " к предыдущему периоду";
}

function Download({ reports, period, catalog, disabled }: { disabled: boolean; reports: MarketReport[]; period: Period; catalog: Props["names"] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<Market[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function download() {
    setBusy(true);
    setError("");
    try {
      const { saveReport } = await import("./workbook");
      await saveReport(reports.filter(r => selected.includes(r.market)), period, catalog);
      dialog.current?.close();
    } catch {
      setError("Не удалось сформировать файл. Повторите выгрузку.");
    } finally { setBusy(false); }
  }
  return <>
    <button className="ozf-btn mgr-end" disabled={disabled || !reports.length} onClick={() => {
      setSelected(reports.map(r => r.market));
      setError("");
      dialog.current?.showModal();
    }}>Скачать финрез XLSX</button>
    <dialog ref={dialog} className="mgr-export" aria-label="Выгрузка финансового результата"
      onCancel={e => { if (busy) e.preventDefault(); }}>
      <h2>Площадки для выгрузки</h2>
      <p>{period.from.split("-").reverse().join(".")} — {period.to.split("-").reverse().join(".")}</p>
      {reports.map(r => <label key={r.market}>
        <input type="checkbox" checked={selected.includes(r.market)} disabled={busy}
          onChange={() => setSelected(toggle(selected, r.market))}/>{names[r.market]}
      </label>)}
      {error && <p role="alert">{error}</p>}
      <div className="mgr-bar">
        <button className="ozf-btn" disabled={busy} onClick={() => dialog.current?.close()}>Отмена</button>
        <button className="ozf-btn ozf-primary mgr-end" onClick={download} disabled={busy || disabled || !selected.length}>
          {busy ? "Формируем…" : "Скачать XLSX"}</button>
      </div>
    </dialog>
  </>;
}

export default function Manager({ names: catalog, yesterday, catalogIncomplete }: Props) {
  const [active, setActive] = useState<Market[]>([...markets]);
  const [from, setFrom] = useState(shift(yesterday, -6));
  const [to, setTo] = useState(yesterday);
  const [selected, setSelected] = useState<FinanceMetric[]>(["orders", "buyouts"]);
  const [attempt, setAttempt] = useState(0);
  const [longRange, setLongRange] = useState("");
  const [current, setCurrent] = useState<Snapshot>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const period = useMemo(() => ({ from, to }), [from, to]);
  const invalid = !active.length ? "Выберите хотя бы одну площадку."
    : !from || !to || from > to || to > yesterday ? "Проверьте даты отчёта."
    : dayCount(period) > 366 ? "Выберите не более 366 дней." : "";
  const rangeKey = [from, to, ...active].join(":");
  const deferred = active.includes("ozon") && dayCount(period) > 31 && longRange !== rangeKey;
  const key = [rangeKey, deferred, attempt].join(":");
  const error = failure?.key === key ? failure.message : "";
  const loading = !invalid && !error && current?.key !== key;
  const stale = !!current && current.key !== key;

  useEffect(() => {
    if (invalid) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      // Commit all sections together. A partial response must never replace a
      // complete report or mix dates between the chart, table and workbook.
      try {
        const [results, ozon] = await Promise.all([
          Promise.allSettled(active.map(market => loadReport(market, period, signal))),
          active.includes("ozon") && !deferred
            ? dailyOzon(period, signal, attempt).catch(() => null)
            : undefined,
        ]);
        if (signal.aborted) return;
        const reports: MarketReport[] = [];
        const errors: string[] = [];
        results.forEach((result, i) => {
          if (result.status === "rejected") {
            const message = result.reason instanceof Error ? result.reason.message : "Ошибка загрузки";
            errors.push(labels[active[i]] + " — " + message);
          } else {
            const report = result.value;
            reports.push(report.market === "ozon" && ozon ? { ...report, daily: ozon } : report);
          }
        });
        if (errors.length || ozon === null) {
          // On a first visit, keep the successfully loaded products available.
          // During a refresh the entire previous snapshot stays mounted.
          if (reports.length) setCurrent(previous => previous ?? {
            key, period, reports, points: [], partial: errors.length > 0,
          });
          throw new Error(errors.join(" ") || "Не удалось загрузить график Озона.");
        }
        const points = deferred ? null : byDay(reports.map(r => r.daily), period);
        const snapshot = { key, period, reports, points };
        setCurrent(snapshot);
        setFailure(undefined);
        if (reports.some(r => r.warnings.length)) return;
        try {
          const old = await Promise.all(active.map(m => loadReport(m, previous(period), signal)));
          if (!signal.aborted && !old.some(r => r.warnings.length)) {
            setCurrent({ ...snapshot, old: total(old.map(r => r.totals)) });
          }
        } catch { /* Comparison is optional. */ }
      } catch (cause) {
        if (signal.aborted) return;
        setFailure({ key, message: cause instanceof Error ? cause.message : "Ошибка загрузки" });
        controller.abort();
      }
    }
    const timer = setTimeout(load, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, period, invalid, key, deferred, attempt]);

  const rows = useMemo(() => products(current?.reports ?? [], catalog), [current?.reports, catalog]);
  const figures = total(current?.reports.map(r => r.totals) ?? []);
  return <div className="ozf-layout mgr-container">
    <section className="ozf-panel mgr-results" aria-label="Сводка">
      <div className="mgr-bar">
        <div className="mgr-bar" role="group" aria-label="Маркетплейсы">{markets.map(m =>
          <button key={m} className="mgr-choice" aria-pressed={active.includes(m)}
            onClick={() => setActive(toggle(active, m))}>{names[m]}</button>)}</div>
        <div className="mgr-bar mgr-dates">
          <DateField value={from} aria-label="Начало периода" onChange={e => setFrom(e.target.value)} max={yesterday}/>
          <DateField value={to} aria-label="Конец периода" onChange={e => setTo(e.target.value)} min={from} max={yesterday}/>
          {loading && current && <span className="mgr-loading" role="status">Обновляем данные…</span>}
        </div>
        {current && <Download key={current.key} reports={current.reports} period={current.period} catalog={catalog} disabled={stale}/>}
      </div>
      {invalid ? <p role="status">{invalid}</p> : error ? <p role="alert" className="ozf-error">
        {error} <button className="ozf-btn" onClick={() => setAttempt(v => v + 1)}>Повторить</button>
      </p> : !current && <p role="status">Формируем сводку…</p>}
      {stale && !loading && <p role="status">Показаны прежние данные за {current.period.from.split("-").reverse().join(".")} — {current.period.to.split("-").reverse().join(".")} ({current.reports.map(r => names[r.market]).join(", ")}).</p>}
      {catalogIncomplete && <p>Справочник Озона доступен не полностью. Для части строк показаны названия площадок.</p>}
      {current?.partial && <p role="status">В таблице только загруженные площадки — {current.reports.map(r => names[r.market]).join(", ")}.</p>}
      {current && !current.partial && <div className="mgr-kpis" role="group" aria-label="Показатели на графике">
        {metrics.map(m => <button className="mgr-choice" key={m.key} aria-pressed={selected.includes(m.key)}
          onClick={() => setSelected(old => old.includes(m.key) ? old.filter(x => x !== m.key) : [...old, m.key])}>
          {m.label}
          <strong>{figures[m.key] == null ? "—" :
            figures[m.key]?.toLocaleString("ru-RU", { maximumFractionDigits: 0 }) + " " + m.unit}</strong>
          <small>{change(figures[m.key], current.old?.[m.key])}</small>
        </button>)}
      </div>}
    </section>
    {current && <>
      {!current.partial && <Chart selected={selected} period={current.period} points={current.points} busy={stale}
        loadLong={() => setLongRange(rangeKey)} />}
      <section className="ozf-panel mgr-products" aria-label="Детализация по товарам">
        <Products rows={rows} />
      </section>
    </>}
  </div>;
}
