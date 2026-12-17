"use client";
import { useEffect, useState } from "react";
import BiChart from "../components/finance/BiChart";
import { dailyChanges, percentageComposition, type FinancePoint, type FinanceMetric } from "../components/finance/finance-series";
import { prepareFinanceSeries } from "../components/finance/finance-series-cache";
import { byDay, dayCount, shift, type MarketReport, type Period } from "./report";

export const metrics = [
  { key: "orders", label: "Заказы", color: "#3671c8", unit: "шт." },
  { key: "buyouts", label: "Выкупы", color: "#9466d5", unit: "шт." },
  { key: "revenue", label: "Выручка", color: "#198275", unit: "₽" },
  { key: "profit", label: "Операционная прибыль", color: "#cf7035", unit: "₽" },
  { key: "advertising", label: "Реклама", color: "#c45387", unit: "₽" },
] as const;
const structure = [
  { key: "profit", label: "Операционная прибыль", color: "#26856b" },
  { key: "advertising", label: "Реклама", color: "#ad5a21" },
  { key: "inbound", label: "Логистика вход", color: "#466fb8" },
  { key: "marketplace", label: "Затраты МП", color: "#6b508c" },
] as const;

type Props = { reports: MarketReport[]; period: Period; selected: FinanceMetric[]; revision: number };

export default function Chart({ reports, period, selected, revision }: Props) {
  const [stack, setStack] = useState(false);
  const [zero, setZero] = useState(false);
  const [allowLong, setAllowLong] = useState(false);
  const [points, setPoints] = useState<FinancePoint[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { from, to } = period;
  const deferred = reports.some(r => r.market === "ozon") && dayCount(period) > 31 && !allowLong;

  useEffect(() => {
    if (deferred) return;
    let live = true;
    async function load() {
      const series: FinancePoint[][] = [];
      for (const report of reports) {
        if (report.market !== "ozon") { series.push(report.daily); continue; }
        // Ozon provides compact daily snapshots. Limit work queued after a date change.
        const daily: FinancePoint[] = [];
        for (let start = from; start <= to && live; start = shift(start, 7)) {
          const end = shift(start, 6);
          const bundle = await prepareFinanceSeries("ozon", start, end < to ? end : to, "manager-" + revision + "-" + attempt);
          daily.push(...dailyChanges(bundle, "ozon"));
        }
        series.push(daily);
      }
      if (live) setPoints(byDay(series, { from, to }));
    }
    load().catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [reports, from, to, deferred, attempt, revision]);

  const lines = metrics.filter(m => selected.includes(m.key));
  const series = stack ? [...structure] : lines;
  const data = (points ?? []).map(p => ({
    day: p.day, values: stack ? percentageComposition(p.composition ?? p.v) : p.v,
  }));
  const gaps = data.some(p => series.some(s => p.values[s.key] == null));
  const available = data.some(p => series.some(s => p.values[s.key] != null));
  return <section className="ozf-dynamics mgr-chart">
    <div className="mgr-bar">
      <div className="bi-switches" role="group" aria-label="Вид графика">
        <button aria-pressed={!stack} onClick={() => setStack(false)}>Показатели</button>
        <button aria-pressed={stack} onClick={() => setStack(true)}>Структура, %</button>
      </div>
      {stack && <h3>Структура затрат и результата</h3>}
      <div className="bi-legend">{series.map(s => <span key={s.key}><i style={{ background: s.color }}/>{s.label}</span>)}</div>
      {!stack && <button className="ozf-btn mgr-end" aria-pressed={zero} onClick={() => setZero(!zero)}>
        {zero ? "Шкала от нуля" : "Автомасштаб"}</button>}
    </div>
    {deferred ? <button className="ozf-btn" onClick={() => setAllowLong(true)}>Загрузить график за {dayCount(period)} дн.</button>
      : error ? <p role="alert">Не удалось получить динамику. <button className="ozf-btn" onClick={() => {
        setError(false); setAttempt(a => a + 1);
      }}>Повторить</button></p>
      : !series.length ? <p>Выберите показатели на плашках выше.</p>
      : !points ? <div className="bi-skeleton" role="status">Загружаем динамику…</div>
      : !available ? <p>Недостаточно данных для графика по выбранным площадкам.</p>
      : <>
        {(gaps || points.some(p => p.provisional)) && <p className="bi-note">
          {stack ? "Доли рассчитаны по известным статьям затрат и прибыли." : "Данные предварительные. Пропуски на графике означают, что данных нет."}
        </p>}
        {!stack && selected.includes("advertising") && <p className="bi-note">На графике показаны расходы кампаний по дням. Начисления по товарам могут отличаться.</p>}
        <BiChart points={data} series={series} stacked={stack} insidePercent={stack} lineOnly={!stack}
          zero={zero} unit={stack ? "%" : lines[0]?.unit} label={stack ? "Доли затрат и прибыли по дням" : "Показатели по дням"} />
      </>}
  </section>;
}
