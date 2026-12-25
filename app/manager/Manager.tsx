"use client";
import { displayNumber } from "@/lib/number-display";
import { krasnoyarskToday } from "@/lib/sku-list/model";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import PeriodPicker from "../ui/PeriodPicker";
import type { FinanceMetric } from "../components/finance/finance-series";
import { dailyOzon } from "./daily-ozon";
import { loadReport } from "./markets";
import { sum, markets, labels, byDay, dayCount, shift, previous, periodError, reportSummary, comparable, products, type Market, type MarketReport, type Period } from "./report";
import Chart, { metrics } from "./Chart";
import Products from "./Products";
import { readReportView, reportChartForDay, saveReportView, visibleReport, type Catalog, type Snapshot, type TableView } from "./report-session";

type Props = { scope: string; yesterday: string };

async function loadCatalog(signal: AbortSignal): Promise<Catalog> {
  const response = await fetch("/api/manager/catalog", { signal, cache: "no-store" }).catch(() => null);
  if (response?.status === 403 || response?.status === 401) throw new Error("Нет доступа к справочнику.");
  if (!response?.ok) return { names: {}, catalogIncomplete: true };
  return response.json();
}

const names = { ozon: "Ozon", wb: "Wildberries", yandex: "Яндекс Маркет" };
function toggle(active: Market[], market: Market) {
  return markets.filter(m => m === market ? !active.includes(m) : active.includes(m));
}
function change(value: number | null, base: number | null | undefined) {
  if (value == null || !base) return null;
  const delta = (value - base) / Math.abs(base);
  return displayNumber(delta, "change", "%", { signed: true, ratio: true }) + " к предыдущему периоду";
}

function Download({ reports, period, catalog, disabled }: { disabled: boolean; reports: MarketReport[]; period: Period; catalog: Catalog["names"] }) {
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
    }}>Скачать</button>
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

const rub=(v:number|null|undefined)=>displayNumber(v,"amount","₽");
const financePaths={ozon:"ozon",wb:"wildberries",yandex:"yandex-market"};
function ReportDetails({reports}:{reports:MarketReport[]}) {
  const [query,search]=useState("");
  const [scope,choose]=useState("");
  const gaps=reports.flatMap(r=>r.items.filter(i=>i.profit==null));
  const popup=useRef<HTMLDialogElement>(null);
  const visible=gaps.filter(i=>(!scope||scope===i.market)&&
    [i.article,i.name,i.code,i.details["Артикул ВБ"],...i.gaps].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <button className="ozf-btn" onClick={()=>popup.current?.showModal()}>Полнота данных · Без расчёта прибыли {gaps.length}</button>
    <dialog className="mgr-export mgr-check" ref={popup} aria-label="Полнота данных">
      <div className="mgr-bar"><h2>Прибыль и реклама по площадкам</h2>
        <button className="ozf-btn mgr-end" onClick={()=>popup.current?.close()}>Закрыть</button>
      </div>
    <div className="mgr-sources">{reports.map(r=><section key={r.market}>
      <strong>{names[r.market]}</strong>
      <div>{r.adBasis} · {rub(r.totals.advertising)}</div>
      {r.campaignSpend!=null&&<div>{r.market==="ozon"?"Performance":"Кампании"} · {rub(r.campaignSpend)} (справочно)</div>}
      {!!r.pendingAds&&<div>Ожидает распределения · {rub(r.pendingAds)}</div>}
      <div>Прибыль рассчитана по {r.items.filter(i=>i.profit!=null).length} из {r.items.length} строк</div>
      <div>Общие корректировки · {rub(r.adjustment)}</div>
      {r.warnings.map(w=><div className="mgr-caution" key={w}>{w}</div>)}
      <a href={"/financier/"+financePaths[r.market]}>Открыть финансы</a>
    </section>)}</div>
    {gaps.length>0&&<>
      <div className="mgr-bar"><input aria-label="Поиск по пропускам" value={query} onChange={e=>search(e.target.value)} placeholder="Артикул, ЕНОТ или причина"/>
      <select aria-label="Площадка с пропусками" value={scope} onChange={e=>choose(e.target.value)}><option value="">Все площадки</option>
        {reports.map(r=><option key={r.market} value={r.market}>{names[r.market]}</option>)}</select> Строк · {visible.length}</div>
      <div className="mgr-missing">{visible.map((r,i)=><div key={r.market+i}>
        <b>{names[r.market]} · {r.code||"Без ЕНОТ"} · {r.article} {r.details["Артикул ВБ"]}</b>
        <span>{r.gaps.join(" · ")||"Требуется проверка финансовых данных"}</span>
      </div>)}</div>
    </>}
    </dialog>
  </>;
}

export default function Manager({ scope, yesterday }: Props) {
  const [chartDay] = useState(krasnoyarskToday);
  const [initial] = useState(() => readReportView(scope));
  const [initialChart] = useState(() => reportChartForDay(initial, chartDay));
  const resumed = initial?.snapshot;
  const [active, setActive] = useState<Market[]>(() => resumed?.reports.map(r => r.market) ?? [...markets]);
  const [period, setPeriod] = useState<Period>(() => resumed?.period ?? { from: shift(yesterday, -6), to: yesterday });
  const { from, to } = period;
  const [selected, setSelected] = useState<FinanceMetric[]>(initialChart.selected);
  const [stack, setStack] = useState(initialChart.stack);
  const [table, setTable] = useState<TableView>(initial?.table ?? { abc: false, query: "", sort: { col: 5, dir: -1 } });
  const [attempt, setAttempt] = useState(resumed?.attempt ?? 0);
  const [longRange, setLongRange] = useState(resumed?.points ? [from, to, ...active].join(":") : "");
  const [snapshot, setCurrent] = useState<Snapshot | undefined>(resumed);
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const invalid = !active.length ? "Выберите хотя бы одну площадку."
    : periodError(period, yesterday);
  const rangeKey = [from, to, ...active].join(":");
  const deferred = active.includes("ozon") && dayCount(period) > 31 && longRange !== rangeKey;
  const key = [rangeKey, deferred, attempt].join(":");
  const error = failure?.key === key ? failure.message : "";
  const current = invalid || (error && snapshot?.key !== key)
    ? undefined : visibleReport(snapshot, key, period, active);
  const loading = !invalid && !error && current?.key !== key;

  useEffect(() => {
    if (current && !loading && !error) {
      saveReportView(scope, { snapshot: current, chartDay, selected, stack, table });
    }
  }, [current, loading, error, scope, chartDay, selected, stack, table]);

  // Updating the optional comparison must not restart or cancel the request.
  const getCurrent = useEffectEvent(() => snapshot);
  useEffect(() => {
    const existing = getCurrent();
    if (invalid || (existing?.key === key && !existing.partial && !existing.chartUnavailable)) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      // Each section must use the same selection, including after a failed refresh.
      try {
        const [results, ozon, catalog] = await Promise.all([
          Promise.allSettled(active.map(market => loadReport(market, period, signal))),
          active.includes("ozon") && !deferred
            ? dailyOzon(period, signal, scope + "-" + attempt).catch(() => null)
            : undefined,
          existing && !existing.catalog.catalogIncomplete ? existing.catalog : loadCatalog(signal),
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
            // Only the summary groups model variants. Purchase cost stays per sold pack.
            for (const item of report.items) if (item.code) item.modelCode=catalog.modelCodes?.[item.code];
            reports.push(report.market === "ozon" && ozon ? { ...report, daily: ozon } : report);
          }
        });
        if (errors.length || ozon === null) {
          // The workbook uses period reports only. A missing daily chart
          // should not prevent exporting an otherwise complete selection.
          setCurrent(reports.length ? {
            key, period, reports, catalog, attempt, points: [],
            partial: errors.length > 0, chartUnavailable: ozon === null,
          } : undefined);
          throw new Error(errors.join(" ") || "Не удалось загрузить график Озона.");
        }
        const points = deferred ? null : byDay(reports.map(r => r.daily), period);
        const snapshot = { key, period, reports, catalog, attempt, points };
        setCurrent(snapshot);
        setFailure(undefined);
        if (!reports.length) return;
        try {
          const old = await Promise.all(active.map(m => loadReport(m, previous(period), signal)));
          if (!signal.aborted) {
            setCurrent({ ...snapshot, old: comparable(reports,old) });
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
  }, [active, period, invalid, key, deferred, attempt, scope]);

  const catalog = current?.catalog.names;
  const rows = useMemo(() => products(current?.reports ?? [], catalog ?? {}), [current?.reports, catalog]);
  const waitingWB=current?.reports.some(r=>r.market==="wb"&&r.allocation && r.allocation!=="confirmed");
  useEffect(()=>{
    if(!waitingWB||loading||error)return;
    const timer=setInterval(()=>{if(!document.hidden)setAttempt(v=>v+1)},90000);
    return ()=>clearInterval(timer);
  },[waitingWB,loading,error]);
  const { figures, coverage } = reportSummary(current?.reports ?? []);
  return <div className="ozf-layout mgr-container">
    <section className="ozf-panel mgr-results" aria-label="Сводка">
      <div className="mgr-bar">
        <div className="mgr-bar" role="group" aria-label="Маркетплейсы">{markets.map(m =>
          <button key={m} className="mgr-choice" aria-pressed={active.includes(m)}
            onClick={() => setActive(toggle(active, m))}>{names[m]}</button>)}</div>
        <div className="mgr-bar mgr-dates">
          <PeriodPicker label="Финансы руководителя" period={period} yesterday={yesterday} onChange={setPeriod} />
          {loading && current && <span className="mgr-loading" role="status">Обновляем данные…</span>}
        </div>
        {current && <Download key={current.key} reports={current.reports} period={current.period} catalog={current.catalog.names} disabled={loading || !!current.partial}/>}
      </div>
      {invalid ? <p role="status">{invalid}</p> : error ? <p role="alert" className="ozf-error">
        {error} <button className="ozf-btn" onClick={() => setAttempt(v => v + 1)}>Повторить</button>
      </p> : !current && <p role="status">Формируем сводку…</p>}
      {current?.catalog.catalogIncomplete && <p>Справочник Озона доступен не полностью. Для части строк показаны названия площадок.</p>}
      {current?.partial && <p role="status">В таблице только загруженные площадки — {current.reports.map(r => names[r.market]).join(", ")}.</p>}
      {current && !current.partial && <div className="mgr-kpis" role="group" aria-label="Показатели на графике">
        {metrics.map(m => {
          const campaigns=m.key==="advertising"&&current.reports.some(r=>r.market!=="yandex");
          if(campaigns&&!current.reports.some(r=>r.market==="ozon")){
            const spend=sum(current.reports.map(r=>r.market==="yandex"?r.totals.advertising:r.campaignSpend??null));
            const partial=current.reports.some(r=>r.warnings.some(w=>/реклам|распредел/i.test(w)));
            return <button className="mgr-choice" key={m.key} aria-pressed={selected.includes(m.key)}
              onClick={()=>setSelected(old=>old.includes(m.key)?old.filter(x=>x!==m.key):[...old,m.key])}>
              {current.reports.some(r=>r.market==="yandex")?"Реклама · кампании и услуги ЯМ":"Реклама · кампании"}
              <strong>{rub(spend)}</strong>
              <small>По начислениям · {rub(figures.advertising)}</small>
              {partial&&<small>Статистика предварительная</small>}
            </button>;
          }
          const marketY=current.reports.find(r=>r.market==="yandex");
          const transit=marketY?.inTransit;
          const comparison = change(figures[m.key], current.old?.[m.key]);
          return <button className="mgr-choice" key={m.key} aria-pressed={selected.includes(m.key)}
            onClick={() => setSelected(old => old.includes(m.key) ? old.filter(x => x !== m.key) : [...old, m.key])}>
          {m.key==="advertising"?"Реклама · начисления":m.label}
          {m.key==="profit"&&figures.profit==null?<><strong>{rub(coverage.partial)}</strong>
            <small>{coverage.partial==null?"Неполные данные":"Предварительно"} · {coverage.known} из {coverage.count} строк</small></>:<>
          <strong>{figures[m.key] == null ? "—" :
            displayNumber(figures[m.key], m.unit === "шт." ? "count" : "amount", m.unit, { card: true })}</strong>
            {m.key==="advertising"&&current.reports.some(r=>r.market==="ozon"&&r.warnings.some(w=>/расходы на рекламу/.test(w)))
              ?<small>Сверка рекламы Ozon продолжается</small>
              :comparison && <small>{comparison}</small>}
            {m.key==="revenue"&&transit?.units!=null&&transit.units>0&&<small>ЯМ в пути · {transit.units} шт. · {rub(transit.value)}</small>}
            {(m.key==="profit"||m.key==="revenue")&&!!marketY?.legacyDeliveries&&<small>ЯМ предварительно · уточняются даты доставки</small>}</>}
            {m.key==="advertising"&&(figures.advertising==null
              ? <small>Нет полных начислений · {current.reports.filter(r=>r.totals.advertising==null).map(r=>names[r.market]).join(", ")}</small>
              : current.reports.some(r=>r.allocation==="provisional")
                ? <small>Доли товаров WB предварительные</small>
                : current.reports.some(r=>r.incomparable?.includes("advertising"))&&<small>Есть предварительные данные</small>)}
          </button>;
        })}
      </div>}
      {current&&!current.partial&&<div className="mgr-bar mgr-health">
        <ReportDetails reports={current.reports}/>
         {figures.profit==null&&coverage.partial!=null
          ? <span>Учтены рассчитанные строки и общие корректировки. {current.reports.some(r=>r.market==="yandex")&&"По Яндексу включены все рассчитанные дни каждого артикула. "}Итог может измениться.</span>
          : current.reports.some(r=>r.warnings.length>0)&&<span>Есть пропуски в данных площадок</span>}
      </div>}
    </section>
    {current && <>
      {!current.partial && !current.chartUnavailable && <Chart selected={selected} period={current.period} points={current.points} busy={loading}
        stack={stack} setStack={setStack} loadLong={() => setLongRange(rangeKey)} />}
      <section className="ozf-panel mgr-products" aria-label="Детализация по товарам">
        <Products rows={rows} view={table} onChange={setTable} />
      </section>
    </>}
  </div>;
}
