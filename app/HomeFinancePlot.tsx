import { homeChartScale } from "./home-chart-scale";
import { chartGrid } from "./components/finance/chart-grid";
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
  return homeChartScale(keys.flatMap(s => points.map(p => p.v[s.key])), unit);
}

function Axis({ axis, grid }: {
  axis: NonNullable<ReturnType<typeof homeChartScale>>;
  grid: ReturnType<typeof chartGrid>;
}) {
  return <div className="home-plot-axis">
    {grid.regular.map(({ at, index }) => {
      const label = axis.labels.length === 2 ? (at === 0.5 ? null : axis.labels[at]) : axis.labels[index];
      return label && <span key={at} style={{ top: at * 100 + "%" }}>{label}</span>;
    })}
    {axis.zero !== undefined && <strong style={{ top: axis.zero * 100 + "%" }}>0 {axis.unit}</strong>}
  </div>;
}

export default function HomeFinancePlot({ points, metrics }: { points: FinancePoint[]; metrics: FinanceMetric[] }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const { left, right, lines } = useMemo(() => {
    const series = options.filter(s => metrics.includes(s.key));
    const cash = scale(points, series, "₽");
    const counts = scale(points, series, "шт.");
    const lines = series.map(s => {
      const axis = s.unit === "₽" ? cash : counts;
      const coords = points.map((p, i) => {
        const value = p.v[s.key];
        return !axis || value == null || !Number.isFinite(value) ? null : { x: points.length === 1 ? 50 : i * 100 / (points.length - 1), y: axis.y(value) };
      });
      const path = coords.map((p, i) => p ? (coords[i-1] ? "L" : "M") + p.x + " " + p.y : "").join(" ");
      return { ...s, coords, path };
    });
    return { left: cash ?? counts, right: cash ? counts : null, lines };
  }, [metrics, points]);
  const hasData = !!left;
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight);
    measure();
    const geometry = observeWorkspaceGeometry(el, [el], measure);
    return () => geometry.dispose();
  }, [hasData]);
  const grid = chartGrid([0, .5, 1], height, left?.zero, right?.zero);
  const active = cursor == null ? null : points[cursor];
  const percent = cursor == null || points.length < 2 ? 50 : cursor * 100 / (points.length - 1);
  return <>
    <div className="home-plot-legend">{lines.map(s =>
      <span key={s.key}><i style={{ background: s.color }}/>{s.name}, {s.unit}</span>
    )}</div>
    {!left ? <div className="home-chart-message">Нет данных за выбранный период</div> :
    <div className="home-plot">
      <Axis axis={left} grid={grid} />
      <div ref={area} className="home-plot-area" tabIndex={0} role="group" aria-label="Динамика по дням. Для выбора даты используйте стрелки."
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
          {grid.regular.map(({ at }) => <line key={at} x2="100" y1={at*100} y2={at*100}
            stroke="var(--ws-border)" vectorEffect="non-scaling-stroke" />)}
          {grid.zeros.map(z => <line key={z.at} data-zero="" x1={z.split && z.right ? 50 : 0}
            x2={z.split && z.left ? 50 : 100} y1={z.at*100} y2={z.at*100} stroke="currentColor"
            strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />)}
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
      {right && <Axis axis={right} grid={grid} />}
    </div>}
  </>;
}
