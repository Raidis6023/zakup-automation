"use client";
import BiChart from "../components/finance/BiChart";
import { ChartSwitch } from "../components/finance/FinancePanel";
import { percentageComposition, type FinancePoint, type FinanceMetric } from "../components/finance/finance-series";
import { dayCount, type Period } from "./report";

export const metrics = [
  { key: "revenue", label: "Выручка", color: "#198275", unit: "₽" },
  { key: "profit", label: "Прибыль от продаж", color: "#cf7035", unit: "₽" },
  { key: "advertising", label: "Реклама", color: "#c45387", unit: "₽" },
  { key: "orders", label: "Заказы", color: "#3671c8", unit: "шт." },
  { key: "buyouts", label: "Выкупы", color: "#9466d5", unit: "шт." },
] as const;
const structure = [
  { key: "profit", label: "Прибыль от продаж", color: "#26856b" },
  { key: "advertising", label: "Реклама", color: "#ad5a21" },
  { key: "inbound", label: "Себестоимость + ТК Маяк", color: "#466fb8" },
  { key: "marketplace", label: "Затраты МП", color: "#6b508c" },
] as const;

type Props = {
  points: FinancePoint[] | null;
  period: Period;
  selected: FinanceMetric[];
  loadLong: () => void;
  busy: boolean;
  stack: boolean;
  setStack: (value: boolean) => void;
};

export default function Chart({ points, period, selected, loadLong, busy, stack, setStack }: Props) {
  const lines = metrics.filter(m => selected.includes(m.key));
  const series = stack ? [...structure] : lines;
  const data = (points ?? []).map(p => ({
    day: p.day, values: stack ? percentageComposition(p.composition ?? p.v) : p.v,
  }));
  const available = data.some(p => series.some(s => p.values[s.key] != null));
  return <section className="ozf-panel mgr-chart" aria-label="Динамика и структура">
    <div className="mgr-chart-bar">
      <ChartSwitch stacked={stack} onSwitch={setStack} />
      <div className="bi-legend">{series.map(s =>
        <span key={s.key}><i style={{ background: s.color }} aria-hidden="true"/>{s.label}</span>
      )}</div>
    </div>
    {!stack && selected.includes("profit") && points?.some(p=>p.partialProfit&&p.v.profit!=null) &&
      <small>Предварительная прибыль по рассчитанным позициям за {points.filter(p=>p.partialProfit&&p.v.profit!=null).map(p=>p.day.split("-").reverse().join(".")).join(", ")}. Общие расходы учтены.</small>}
    {points === null ? <button className="ozf-btn" disabled={busy} onClick={loadLong}>Загрузить график за {dayCount(period)} дн.</button>
      : !series.length ? <p>Выберите показатели на плашках выше.</p>
      : !available ? <p>Недостаточно данных для графика по выбранным площадкам.</p>
      : <BiChart points={data} series={series} stacked={stack} insidePercent={stack} lineOnly={!stack}
          fit unit={stack ? "%" : lines[0]?.unit} label={stack ? "Доли затрат и прибыли по дням" : "Показатели по дням"} />}
  </section>;
}
