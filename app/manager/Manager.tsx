"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { DateField } from "../ui/WorkspaceDateFields";
import type { FinanceMetric } from "../components/finance/finance-series";
import FinancePanel from "../components/finance/FinancePanel";
import { loadReport } from "./markets";
import { markets, labels, dayCount, shift, previous, total, products, type Market, type MarketReport, type Period } from "./report";
import Chart, { metrics } from "./Chart";
import Products from "./Products";

type Props = { names: Record<string, string>; yesterday: string; catalogIncomplete: boolean };
type Snapshot = { key: string; reports: MarketReport[]; errors: string[]; old?: ReturnType<typeof total> };
const names = { ozon: "Ozon", wb: "Wildberries", yandex: "Яндекс Маркет" };
function toggle(active: Market[], market: Market) {
  return markets.filter(m => m === market ? !active.includes(m) : active.includes(m));
}
function change(value: number | null, base: number | null | undefined) {
  if (value == null || !base) return "Нет сравнения";
  const delta = (value - base) / Math.abs(base);
  return delta.toLocaleString("ru-RU", { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 1 }) + " к предыдущему периоду";
}

function Download({ reports, period, catalog }: { reports: MarketReport[]; period: Period; catalog: Props["names"] }) {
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
    <button className="ozf-btn mgr-end" disabled={!reports.length} onClick={() => {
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
        <button className="ozf-btn ozf-primary mgr-end" onClick={download} disabled={busy || !selected.length}>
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
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<Snapshot>();
  const period = useMemo(() => ({ from, to }), [from, to]);
  const invalid = !active.length ? "Выберите хотя бы одну площадку."
    : !from || !to || from > to || to > yesterday ? "Проверьте даты отчёта."
    : dayCount(period) > 366 ? "Выберите не более 366 дней." : "";
  const key = [from, to, ...active, revision].join(":");
  const current = state?.key === key ? state : undefined;

  useEffect(() => {
    if (invalid) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const results = await Promise.allSettled(active.map(m => loadReport(m, period, signal)));
      if (signal.aborted) return;
      const reports: MarketReport[] = [], errors: string[] = [];
      results.forEach((result, i) => {
        if (result.status === "fulfilled") reports.push(result.value);
        else errors.push(labels[active[i]] + " — " + (result.reason instanceof Error ? result.reason.message : "Ошибка загрузки"));
      });
      setState({ key, reports, errors });
      if (errors.length || reports.some(report => report.warnings.length)) return;
      try {
        const old = await Promise.all(active.map(m => loadReport(m, previous(period), signal)));
        if (!signal.aborted && !old.some(r => r.warnings.length)) {
          setState({ key, reports, errors, old: total(old.map(r => r.totals)) });
        }
      } catch { /* A missing previous period must not invalidate the requested one. */ }
    }
    const timer = setTimeout(load, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, period, invalid, key]);

  const rows = useMemo(() => products(current?.reports ?? [], catalog), [current?.reports, catalog]);
  const figures = total(current?.reports.map(r => r.totals) ?? []);
  const incomplete = Boolean(current?.errors.length);
  const warnings = current?.reports.flatMap(r => r.warnings.map(w => labels[r.market] + " — " + w)) ?? [];
  return <div className="ozf-layout mgr-container">
    <section className="ozf-panel mgr-bar">
      <div className="mgr-bar" role="group" aria-label="Маркетплейсы">{markets.map(m =>
        <button key={m} className="mgr-choice" aria-pressed={active.includes(m)}
          onClick={() => setActive(toggle(active, m))}>{names[m]}</button>)}</div>
      <div className="mgr-bar mgr-dates">
        <DateField value={from} aria-label="Начало периода" onChange={e => setFrom(e.target.value)} max={yesterday}/>
        <DateField value={to} aria-label="Конец периода" onChange={e => setTo(e.target.value)} min={from} max={yesterday}/>
      </div>
      <button className="ozf-btn mgr-end" disabled={!!invalid || !current} onClick={() => setRevision(r => r + 1)}>Обновить</button>
    </section>
    {invalid ? <p role="status">{invalid}</p> : !current ? <section className="ozf-panel" role="status">Формируем сводку…</section> :
      <>
        <FinancePanel kind="summary" actions={<Download reports={current.reports} period={period} catalog={catalog} />}>
          <div className="mgr-results">
            {current.errors.map(e => <p className="ozf-error" role="alert" key={e}>{e}</p>)}
            {incomplete && <p role="status">Для общей сводки повторите загрузку или отключите недоступные площадки.</p>}
            {warnings.length > 0 && <div className="ozf-notice" role="status">Предварительные данные. {warnings.join(" ")}</div>}
            {catalogIncomplete && <p>Справочник Озона доступен не полностью. Для части строк показаны названия площадок.</p>}
            {!incomplete && !!current.reports.length &&
              <div className="mgr-kpis" role="group" aria-label="Показатели на графике">
                {metrics.map(m => <button className="mgr-choice" key={m.key} aria-pressed={selected.includes(m.key)}
                  onClick={() => setSelected(old => old.includes(m.key) ? old.filter(x => x !== m.key) : [...old, m.key])}>
                  {m.label}
                  <strong>{figures[m.key] == null ? "—" :
                    figures[m.key]?.toLocaleString("ru-RU", { maximumFractionDigits: 0 }) + " " + m.unit}</strong>
                  <small>{change(figures[m.key], current.old?.[m.key])}</small>
                </button>)}
              </div>}
          </div>
        </FinancePanel>
        {!incomplete && !!current.reports.length &&
          <Chart key={key} selected={selected} reports={current.reports} period={period} revision={revision} />}
        {!!current.reports.length && <FinancePanel kind="products">
          {incomplete && <h3>Только загруженные площадки — {current.reports.map(r => labels[r.market]).join(", ")}</h3>}
          <Products rows={rows} />
        </FinancePanel>}
      </>}
  </div>;
}
