import { useMemo, useState, type CSSProperties } from "react";
import type { FinanceMetric, FinancePoint } from "./components/finance/finance-series";

export const options = [
  { key: "revenue", name: "Выручка", unit: "₽", color: "#198f80" },
  { key: "profit", name: "Прибыль от продаж", unit: "₽", color: "#db7837" },
  { key: "advertising", name: "Реклама", unit: "₽", color: "#cf5891" },
  { key: "orders", name: "Заказы", unit: "шт.", color: "#4784db" },
  { key: "buyouts", name: "Выкупы", unit: "шт.", color: "#a271dc" },
] as const;
type Option = typeof options[number];
const short = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 1 });
const exact = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const date = (day: string) => day.split("-").reverse().join(".");

function scale(points: FinancePoint[], series: Option[], unit: Option["unit"]) {
  const keys = series.filter(s => s.unit === unit);
  const values = keys.flatMap(s => points.map(p => p.v[s.key])).filter(v => v != null);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values) || (min < 0 ? 0 : 1);
  const span = max - min;
  const ticks = unit === "шт." && span % 2 ? [max, min] : [max, min + span / 2, min];
  return { y: (v: number) => (max - v) / span * 100, ticks, unit };
}

function Axis({ axis }: { axis: ReturnType<typeof scale> }) {
  return <div className="home-plot-axis">{axis.ticks.map((v, i) =>
    <span key={i} style={{ top: axis.y(v) + "%" }}>{short.format(v)}{i === 0 && " " + axis.unit}</span>
  )}</div>;
}

export default function HomeFinancePlot({ points, metrics }: { points: FinancePoint[]; metrics: FinanceMetric[] }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const { left, right, lines } = useMemo(() => {
    const series = options.filter(s => metrics.includes(s.key));
    const cash = scale(points, series, "₽");
    const counts = scale(points, series, "шт.");
    const mixed = series.some(s => s.unit === "₽") && series.some(s => s.unit === "шт.");
    const lines = series.map(s => {
      const axis = s.unit === "₽" ? cash : counts;
      const coords = points.map((p, i) => {
        const value = p.v[s.key];
        return value == null ? null : { x: points.length === 1 ? 50 : i * 100 / (points.length - 1), y: axis.y(value) };
      });
      const path = coords.map((p, i) => p ? (coords[i-1] ? "L" : "M") + p.x + " " + p.y : "").join(" ");
      return { ...s, coords, path };
    });
    return { left: series[0].unit === "₽" ? cash : counts, right: mixed ? counts : null, lines };
  }, [metrics, points]);
  const active = cursor == null ? null : points[cursor];
  const percent = cursor == null || points.length < 2 ? 50 : cursor * 100 / (points.length - 1);
  return <>
    <div className="home-plot-legend">{lines.map(s =>
      <span key={s.key}><i style={{ background: s.color }}/>{s.name}, {s.unit}</span>
    )}</div>
    {!lines.some(s => s.path.trim()) ? <div className="home-chart-message">Нет данных за выбранный период</div> :
    <div className="home-plot">
      <Axis axis={left} />
      <div className="home-plot-area" tabIndex={0} role="group" aria-label="Динамика по дням. Для выбора даты используйте стрелки."
        onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect();
          setCursor(Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (points.length - 1)));
        }}
        onPointerLeave={() => setCursor(null)} onBlur={() => setCursor(null)}
        onKeyDown={e => {
          if (e.key === "Escape") setCursor(null);
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          setCursor(Math.max(0, Math.min(points.length - 1, (cursor ?? -1) + (e.key === "ArrowLeft" ? -1 : 1))));
        }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {lines.map(s => <path key={s.key} d={s.path} fill="none" strokeWidth={2} stroke={s.color}
            strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>)}
        </svg>
        {lines.map(s => s.coords.map((p, i, a) => p && (cursor === i || points.length <= 14 || (!a[i-1] && !a[i+1])) &&
          <i key={s.key+i} style={{ left: p.x+"%", top: p.y+"%", background: s.color }} />))}
        <div className="home-plot-dates">
          <span>{date(points[0].day)}</span>
          {points.length > 1 && <span>{date(points[points.length-1].day)}</span>}
        </div>
        {active && <>
          <div className="home-plot-guide" style={{ left: percent + "%" }}/>
          <div className="home-plot-tip" role="status" style={{ "--cursor": percent+"%" } as CSSProperties}>
            <strong>{date(active.day)}</strong>
            {lines.map(s => {
              const value = active.v[s.key];
              return <div key={s.key}><i style={{ background: s.color }}/>{s.name}
                <b>{value == null ? "—" : exact.format(value) + " " + s.unit}</b></div>;
            })}
          </div>
        </>}
      </div>
      {right && <Axis axis={right} />}
    </div>}
  </>;
}
