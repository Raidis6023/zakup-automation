"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { FinanceMetric, FinancePoint } from "./components/finance/finance-series";
import { chartDays } from "./home-finance";
import {
  CARD_GAP, CHART_MIN_HEIGHT, CHART_MIN_WIDTH, chartBounds, pixelStyle, resizeCardRectangle, type PixelGrid,
  type CardRectangle, type MetricId, type ResizeEdge,
} from "./home-marketplace-layout";
import { dailyOzon } from "./manager/daily-ozon";
import type { Period } from "./manager/report";
import HomeFinancePlot, { options } from "./HomeFinancePlot";

type Props = {
  id: MetricId;
  title: string;
  brand: ReactNode;
  scope: string;
  period: Period;
  results: Parameters<typeof chartDays>[2];
  invalid: string;
  ready: boolean;
  failed: boolean;
  retry: () => void;
  board: PixelGrid & { width: number; height: number };
  compact: boolean;
  card?: CardRectangle;
  layer: number;
  raise: () => void;
  close: () => void;
};
type Settings = { metrics: FinanceMetric[]; rect?: CardRectangle };
type Gesture = { x: number; y: number; start: CardRectangle; edge?: ResizeEdge };
const edges: ResizeEdge[] = ["left","right","top","bottom","top-left","top-right","bottom-left","bottom-right"];

function restore(key: string): Settings {
  const initial: Settings = { metrics: ["revenue", "profit"] };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    const keys = options.filter(s => Array.isArray(saved?.metrics) && saved.metrics.includes(s.key));
    if (Array.isArray(saved?.metrics) && keys.length === saved.metrics.length && keys.length <= 3) initial.metrics = keys.map(s => s.key);
    const r = saved?.rect;
    if (r && [r.x, r.y, r.width, r.height].every(Number.isFinite)) initial.rect = r;
  } catch { /* The chart works without local storage. */ }
  return initial;
}

function Series({ id, period, scope, results, metrics }: Pick<Props, "id" | "period" | "scope" | "results"> & Pick<Settings, "metrics">) {
  const [ozon, setOzon] = useState<FinancePoint[] | "failed">();
  const [attempt, setAttempt] = useState(0);
  const { from, to } = period;
  useEffect(() => {
    if (id !== "all" && id !== "ozon") return;
    const controller = new AbortController();
    const { signal } = controller;
    dailyOzon({ from, to }, signal, scope + "-home-" + attempt)
      .then(days => { if (!signal.aborted) setOzon(days); })
      .catch(() => { if (!signal.aborted) setOzon("failed"); });
    return () => controller.abort();
  }, [id, from, to, scope, attempt]);
  const points = useMemo(() => ozon === "failed" ? null : chartDays(id, period, results, ozon),
    [id, period, results, ozon]);

  if (ozon === "failed") return <div className="home-chart-message">
    Не удалось загрузить динамику Ozon.
    <button type="button" onClick={() => { setOzon(undefined); setAttempt(n => n + 1); }}>Повторить</button>
  </div>;
  return points ? <HomeFinancePlot points={points} metrics={metrics} /> :
    <div className="home-chart-message">Загрузка графика…</div>;
}

export default function HomeFinanceChart(props: Props) {
  const { id, title, board, card, compact, period, layer, raise, close } = props;
  const key = "workspace-home-chart-v1-" + id;
  const [settings, setSettings] = useState(() => restore(key));
  const [compactRect, setCompactRect] = useState<CardRectangle>();
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [preview, setPreview] = useState<CardRectangle>();
  const [menu, setMenu] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const { metrics } = settings;
  const below = card ? card.y + card.height + CARD_GAP : 0;
  const [initial] = useState(() => ({
    x: card?.x ?? 0,
    y: below + CHART_MIN_HEIGHT <= board.height ? below : (card?.y ?? 0) - 290 - CARD_GAP,
    width: card?.width ?? board.width,
    height: below + CHART_MIN_HEIGHT <= board.height ? Math.min(board.height - below, 290) : 290,
  }));
  const savedRect = compact ? compactRect : settings.rect;
  const floating = !compact || !!savedRect || !!gesture;
  const rect = chartBounds(preview ?? gesture?.start ?? savedRect ?? initial, board);

  useEffect(() => {
    if (!menu) return;
    function outside(e: Event) {
      if (!picker.current?.contains(e.target as Node)) setMenu(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setMenu(false);
      picker.current?.querySelector("button")?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  function save(next: Settings) {
    setSettings(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Optional preference. */ }
  }
  function start(e: PointerEvent<HTMLElement>, edge?: ResizeEdge) {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button, .home-chart-picker")) return;
    const panel = e.currentTarget.closest("section")!;
    const origin = floating ? rect : {
      x: panel.offsetLeft, y: panel.offsetTop, width: panel.offsetWidth, height: panel.offsetHeight,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setGesture({ x: e.clientX, y: e.clientY, start: origin, edge });
  }
  function move(e: PointerEvent<HTMLElement>) {
    if (!gesture || !e.isPrimary) return;
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
    const r = gesture.start;
    setPreview(gesture.edge
      ? resizeCardRectangle(r, gesture.edge, dx, dy, CHART_MIN_WIDTH, board.width, board.height, CHART_MIN_HEIGHT)
      : chartBounds({ ...r, x: r.x + dx, y: r.y + dy }, board));
  }
  function end(e: PointerEvent<HTMLElement>) {
    if (!gesture || !e.isPrimary) return;
    if (preview && e.type === "pointerup") {
      if (compact) setCompactRect(rect);
      else save({ ...settings, rect });
    }
    setGesture(null);
    setPreview(undefined);
  }

  return <div className="home-chart-anchor">
    {gesture && !gesture.edge && <div className="home-marketplace-drop-slot" aria-hidden
      style={{ left: gesture.start.x, top: gesture.start.y, width: gesture.start.width, height: gesture.start.height, zIndex: 19 }} />}
    <section className="home-finance-chart" aria-label={"Динамика · " + title}
      style={{ zIndex: 20 + layer, ...(floating ? { position: "absolute", ...pixelStyle(rect, board) } : {}) }}
      onPointerDownCapture={raise} onFocusCapture={raise} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <header onPointerDown={e => start(e)}>
        {props.brand}
        <div className="home-chart-picker" ref={picker}>
          <button type="button" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            Показатели{metrics.length ? ` (${metrics.length} из 3)` : ""}
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
          {menu && <div role="group" aria-label="До трёх показателей">
            {options.map(s => {
              const selected = metrics.includes(s.key);
              return <label key={s.key}>
                <input type="checkbox" checked={selected} disabled={!selected && metrics.length === 3}
                  onChange={() => save({ ...settings, metrics: selected ? metrics.filter(k => k !== s.key) : [...metrics, s.key] })}/>
                {s.name} ({s.unit})
              </label>;
            })}
          </div>}
        </div>
        <button type="button" onClick={close} aria-label={"Закрыть график · " + title}>×</button>
      </header>
      {!metrics.length ? (
        <div className="home-chart-message" role="status">Выберите показатели для отображения графика</div>
      ) : props.invalid || !props.ready ? <div className="home-chart-message">
        {props.invalid || (props.failed ? <>Нет данных отчёта. <button type="button" onClick={props.retry}>Повторить</button></> : "Загрузка…")}
      </div> : <Series key={period.from + period.to} id={id} scope={props.scope} period={period} results={props.results} metrics={metrics} />}
      {edges.map(edge => <span key={edge} aria-hidden="true"
        className={"home-marketplace-resize-handle home-marketplace-resize-handle--" + edge}
        onPointerDown={e => start(e, edge)} />)}
    </section>
  </div>;
}
