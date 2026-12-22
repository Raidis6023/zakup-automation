import { observeWorkspaceGeometry } from "./ui/sidebar-motion";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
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

const monthYear = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });

function DateAxis({ points }: { points: FinancePoint[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ width: 0, start: 0, end: 0, full: 64, short: 30, day: 14 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const samples = Array.from(el.querySelectorAll("i"));
    const measure = () => {
      const [full, short, day] = samples.map(sample => Math.ceil(sample.getBoundingClientRect().width));
      const box = el.getBoundingClientRect();
      const panel = el.closest("section")!.getBoundingClientRect();
      setSpace({ width: el.clientWidth, start: box.left - panel.left - 6, end: panel.right - box.right - 6, full, short, day });
    };
    measure();
    const geometry = observeWorkspaceGeometry(el, [el, ...samples], measure);
    return () => geometry.dispose();
  }, []);

  const last = points.length - 1;
  const firstDay = points[0].day, lastDay = points[last].day;
  const sameYear = firstDay.slice(0, 4) === lastDay.slice(0, 4);
  const sameMonth = firstDay.slice(0, 7) === lastDay.slice(0, 7);
  const formats = [
    { length: 10, width: space.full, caption: "" },
    ...(sameYear ? [{ length: 5, width: space.short, caption: firstDay.slice(0, 4) }] : []),
    ...(sameMonth ? [{ length: 2, width: space.day, caption: monthYear.format(new Date(firstDay)) }] : []),
  ];
  // Use the longest format that fits every day. On a long range thin labels only.
  const spacing = (width: number) => width + 6 + Math.max(0, width / 2 - Math.min(space.start, space.end));
  const fit = formats.find(f => !last || space.width / last >= spacing(f.width)) ?? formats[formats.length - 1];
  const step = Math.max(1, Math.ceil(spacing(fit.width) * last / Math.max(1, space.width)));
  const intervals = last ? Math.max(1, Math.floor(last / step)) : 0;
  return <div className="home-plot-dates" ref={ref}>
    <i aria-hidden>00.00.0000</i><i aria-hidden>00.00</i><i aria-hidden>00</i>
    {Array.from({ length: intervals + 1 }, (_, tick) => {
      const index = intervals ? Math.round(last * tick / intervals) : 0;
      const day = points[index].day;
      const center = last ? space.width * index / last : space.width / 2;
      const offset = Math.max(-space.start, Math.min(space.width + space.end - fit.width, center - fit.width / 2));
      return <time key={day} dateTime={day} aria-label={date(day)} style={{ left: Math.round(offset) }}>
        {date(day).slice(0, fit.length)}
      </time>;
    })}
    {fit.caption && <span>{fit.caption}</span>}
  </div>;
}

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
    <span key={i}>{short.format(v)}{i === 0 && " " + axis.unit}</span>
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
        <DateAxis points={points} />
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
