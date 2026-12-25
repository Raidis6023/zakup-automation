"use client";

import { displayNumber } from "@/lib/number-display";
import {
  useEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { todayKrasnoyarsk } from "./ui/WorkspaceDateFields";
import PeriodPicker from "./ui/PeriodPicker";
import { initialPeriods, restorePeriods, useHomeReports } from "./home-finance";
import { periodError, shift, type Period } from "./manager/report";
import WorkspaceMarketplaceLogo from "./WorkspaceMarketplaceLogos";
import HomeFinanceChart from "./HomeFinanceChart";
import { observeWorkspaceGeometry } from "./ui/sidebar-motion";
import {
  METRIC_IDS, DEFAULT_SLOTS, DEFAULT_SIZES,
  CARD_GAP, CARD_HEIGHT, migrateSlot, minimumCardWidth,
  baseCardWidth, assistantReserve, collides, planCardLayout,
  dropCard, pixelStyle, resizeTile,
  type MetricId, type SlotMap, type SizeMap, type CardLayout, type CardOrigins,
  type CardRectangle, type ResizeEdge,
} from "./home-marketplace-layout";

type MarketplaceKind = Exclude<MetricId, "all">;
const metrics: { id: MetricId; title: string }[] = [
  { id: "all", title: "Все МП" }, { id: "ozon", title: "Ozon" },
  { id: "wildberries", title: "Wildberries" }, { id: "yandex-market", title: "Яндекс Маркет" },
];

type Position = { x: number; y: number };
type DragState = { id: MetricId; offsetX: number; offsetY: number; position?: Position };
type ResizeState = {
  id: MetricId;
  edge: ResizeEdge;
  startX: number;
  startY: number;
  original: CardRectangle;
  preview?: CardRectangle;
};

const SLOTS_STORAGE_KEY = "workspace-home-marketplace-card-slots-v2";
const SIZES_STORAGE_KEY = "workspace-home-marketplace-card-sizes-v1";
const PERIOD_STORAGE_KEY = "workspace-home-marketplace-periods-v3";
const ORIGINS_STORAGE_KEY = "workspace-home-marketplace-card-anchors-v1";
function formatRubles(value: number | null) {
  return displayNumber(value, "amount", "₽", { card: true });
}
function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function readSavedSlots(): SlotMap | null {
  try {
    const saved = window.localStorage.getItem(SLOTS_STORAGE_KEY);
    const parsed = JSON.parse(saved ?? window.localStorage.getItem("workspace-home-marketplace-card-slots-v1") ?? "null");
    if (!parsed || typeof parsed !== "object") return null;
    const values = METRIC_IDS.map(id => parsed[id]);
    if (!values.every(value => Number.isInteger(value) && value >= 0) ||
        new Set(values).size !== METRIC_IDS.length) return null;
    if (!saved) for (const id of METRIC_IDS) parsed[id] = migrateSlot(parsed[id]);
    return parsed as SlotMap;
  } catch { return null; }
}

function readSavedSizes(): SizeMap | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SIZES_STORAGE_KEY) || "null");
    if (!parsed || typeof parsed !== "object") return null;
    if (!METRIC_IDS.every(id => {
      const item = parsed[id];
      return item &&
        Number.isFinite(item.widthUnits) && item.widthUnits >= 0.49999 && item.widthUnits <= 5 &&
        Number.isFinite(item.height) && item.height >= CARD_HEIGHT && item.height <= 2000;
    })) return null;
    return parsed as SizeMap;
  } catch { return null; }
}

function readSavedOrigins(): CardOrigins {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(ORIGINS_STORAGE_KEY) || "null"
    );
    if (!parsed || typeof parsed !== "object") return {};
    const result: CardOrigins = {};
    for (const id of METRIC_IDS) {
      const maybe = (parsed as Record<string, { x?: unknown; y?: unknown }>)[id];
      if (maybe &&
          typeof maybe.x === "number" && Number.isFinite(maybe.x) &&
          typeof maybe.y === "number" && Number.isFinite(maybe.y) &&
          maybe.x >= 0 && maybe.x <= 1 &&
          maybe.y >= 0 && maybe.y <= 1) {
        result[id] = { x: maybe.x, y: maybe.y };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function readSavedPeriods(yesterday: string) {
  try {
    return restorePeriods(yesterday, JSON.parse(window.localStorage.getItem(PERIOD_STORAGE_KEY) || "null"));
  } catch { return initialPeriods(yesterday); }
}

function store(key: string, value: unknown) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Preferences remain functional if local storage is disabled. */ }
}

export default function HomeMarketplaceCards({ yesterday: serverYesterday, accessError, scope, widgets }: {
  widgets: readonly MetricId[];
  scope: string;
  yesterday: string;
  accessError: string;
}) {
  const boardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const [openCharts, setOpenCharts] = useState<MetricId[]>([]);

  const [slots, setSlots] = useState<SlotMap>(DEFAULT_SLOTS);
  const [sizes, setSizes] = useState<SizeMap>(DEFAULT_SIZES);
  const [origins, setOrigins] = useState<CardOrigins>({});
  const [selection, setSelection] = useState(() => ({
    yesterday: serverYesterday, periods: initialPeriods(serverYesterday), ready: false,
  }));
  const { yesterday, periods, ready } = selection;
  const { summaries, results, retry } = useHomeReports(ready && !accessError ? periods : null, yesterday, widgets);
  const [boardSize, setBoardSize] = useState({ width: 0, height: 0, viewportWidth: 0, left: 0, top: 0, ratio: 1 });
  const [draggingId, setDraggingId] = useState<MetricId | null>(null);
  const [dragPosition, setDragPosition] = useState<Position | null>(null);
  const [resize, setResize] = useState<{ id: MetricId; rect: CardRectangle } | null>(null);

  useEffect(() => {
    const savedSlots = readSavedSlots();
    const savedSizes = readSavedSizes();
    const savedOrigins = readSavedOrigins();
    setOrigins(savedOrigins);
    if (savedSlots) setSlots(savedSlots);
    if (savedSizes) setSizes(savedSizes);
  }, []);

  useEffect(() => {
    // Also handle a tab restored from the browser cache or left open overnight.
    function resume() {
      if (document.hidden) return;
      const lastDay = shift(todayKrasnoyarsk(), -1);
      if (ready && lastDay === yesterday) return;
      setSelection({ yesterday: lastDay, periods: readSavedPeriods(lastDay), ready: true });
    }
    resume();
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [ready, yesterday]);

  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    function measure() {
      if (!board) return;
      const { left, top } = board.getBoundingClientRect();
      const next = {
        left, top, ratio: window.devicePixelRatio || 1,
        width: board.clientWidth,
        height: board.clientHeight,
        viewportWidth: window.innerWidth,
      };
      setBoardSize(current =>
        current.width === next.width && current.height === next.height &&
        current.left === left && current.top === top && current.ratio === next.ratio &&
        current.viewportWidth === next.viewportWidth ? current : next
      );
    }
    measure();
    const geometry = observeWorkspaceGeometry(board, [board], measure);
    return () => geometry.dispose();
  }, []);

  const cardWidth = baseCardWidth(boardSize.width);
  const requestedLayout = useMemo(
    () => planCardLayout(
      slots, sizes, boardSize.width, boardSize.height, boardSize.viewportWidth, origins,
    ),
    [slots, sizes, origins, boardSize],
  );
  const fallbackLayout = useMemo(
    () => planCardLayout(
      slots, DEFAULT_SIZES, boardSize.width, boardSize.height, boardSize.viewportWidth,
    ),
    [slots, boardSize],
  );
  // Old sizes must never make the dashboard disappear on a smaller monitor.
  const layout = requestedLayout ?? fallbackLayout;
  const single = widgets.length === 1;
  function tile(id: MetricId, placed: CardLayout) {
    if (!single) return placed[id];
    // Hidden marketplaces must not constrain the one visible widget.
    const { width, height, viewportWidth } = boardSize;
    const rect = {
      x: 0, y: 0, width: Math.max(minimumCardWidth(cardWidth), sizes[id].widthUnits * cardWidth),
      height: sizes[id].height,
    };
    if (rect.width > width || rect.height > height || collides(rect, assistantReserve(width, height, viewportWidth))) {
      return { x: 0, y: 0, width: cardWidth, height: CARD_HEIGHT };
    }
    return rect;
  }
  function neighbours(id: MetricId, placed: CardLayout) {
    return widgets.filter(other => other !== id).map(other => placed[other]);
  }

  function changePeriod(id: MetricId, range: Period) {
    if (periodError(range, yesterday)) return;
    const nextPeriods = { ...periods, [id]: range };
    if (id === "all") {
      for (const metric of metrics) nextPeriods[metric.id] = range;
    }
    const next = { yesterday, periods: nextPeriods };
    setSelection({ ...next, ready: true });
    store(PERIOD_STORAGE_KEY, next);
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>, id: MetricId) {
    if (!event.isPrimary || event.button !== 0 || resize || !layout) return;
    // Controls are not drag handles.
    if ((event.target as HTMLElement).closest("button, [data-workspace-picker-popup]")) return;
    const card = event.currentTarget.closest("article");
    if (!card) return;
    const cardRect = card.getBoundingClientRect();
    dragRef.current = {
      id,
      offsetX: event.clientX - cardRect.left,
      offsetY: event.clientY - cardRect.top,
    };
    setDraggingId(id);
    setDragPosition({ x: layout[id].x, y: layout[id].y });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const board = boardRef.current;
    const drag = dragRef.current;
    if (!board || !drag || !layout) return;
    const rect = board.getBoundingClientRect();
    const actual = layout[drag.id];
    const position = {
      x: clamp(event.clientX - rect.left - drag.offsetX, 0, board.clientWidth - actual.width),
      y: clamp(event.clientY - rect.top - drag.offsetY, 0, board.clientHeight - actual.height),
    };
    // Prevent the moving card from covering the assistant at the bottom right.
    const reserve = assistantReserve(
      board.clientWidth, board.clientHeight, window.innerWidth,
    );
    if (collides({ ...position, width: actual.width, height: actual.height }, reserve)) {
      const beside = reserve.x - actual.width - CARD_GAP;
      const above = reserve.y - actual.height - CARD_GAP;
      if (beside >= 0 && (above < 0 || position.x - beside < position.y - above)) {
        position.x = beside;
      } else {
        position.y = Math.max(0, above);
      }
    }
    drag.position = position;
    setDragPosition(position);
  }

  function commitTile(id: MetricId, rect: CardRectangle) {
    if (!layout || cardWidth <= 0) return;
    const nextSizes = { ...(single || requestedLayout ? sizes : DEFAULT_SIZES),
      [id]: { widthUnits: rect.width / cardWidth, height: rect.height },
    };
    const nextOrigins: CardOrigins = { ...origins };
    // Freeze the actual rectangles, including custom sizes and legacy layouts.
    for (const other of widgets) {
      const r = other === id ? rect : layout[other];
      nextOrigins[other] = { x: r.x / boardSize.width, y: r.y / boardSize.height };
    }
    setSizes(nextSizes);
    setOrigins(nextOrigins);
    store(SIZES_STORAGE_KEY, nextSizes);
    store(ORIGINS_STORAGE_KEY, nextOrigins);
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (layout && drag.position && event.type === "pointerup") {
      const original = layout[drag.id];
      const rect = dropCard(original, drag.position, neighbours(drag.id, layout), boardSize);
      if (rect !== original) commitTile(drag.id, rect);
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDraggingId(null);
    setDragPosition(null);
  }

  function startResize(
    event: ReactPointerEvent<HTMLSpanElement>,
    id: MetricId,
    edge: ResizeEdge,
  ) {
    if (event.button !== 0 || !event.isPrimary || draggingId || !layout) return;
    event.preventDefault();
    event.stopPropagation();
    resizeRef.current = {
      id, edge, startX: event.clientX, startY: event.clientY,
      original: tile(id, layout),
    };
    setResize({ id, rect: resizeRef.current.original });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveResize(event: ReactPointerEvent<HTMLSpanElement>) {
    const active = resizeRef.current;
    if (!active || !layout) return;
    event.preventDefault();
    event.stopPropagation();
    active.preview = resizeTile(active.original, active.edge,
      event.clientX - active.startX, event.clientY - active.startY,
      neighbours(active.id, layout), boardSize);
    setResize({ id: active.id, rect: active.preview });
  }

  function endResize(event: ReactPointerEvent<HTMLSpanElement>) {
    if (!resizeRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const { id, preview } = resizeRef.current;
    if (preview && event.type === "pointerup") commitTile(id, preview);
    resizeRef.current = null;
    setResize(null);
  }

  function resizeWithKeyboard(
    event: ReactKeyboardEvent<HTMLSpanElement>,
    id: MetricId,
    edge: ResizeEdge,
  ) {
    if (!layout) return;
    const dx = event.key === "ArrowLeft" ? -24 : event.key === "ArrowRight" ? 24 : 0;
    const dy = event.key === "ArrowUp" ? -24 : event.key === "ArrowDown" ? 24 : 0;
    const changeX = edge.includes("left") || edge.includes("right");
    const changeY = edge.includes("top") || edge.includes("bottom");
    if ((!dx && !dy) || (dx && !changeX) || (dy && !changeY)) return;
    event.preventDefault();
    event.stopPropagation();
    commitTile(id, resizeTile(tile(id, layout), edge, dx, dy, neighbours(id, layout), boardSize));
  }

  function showChart(id: MetricId) {
    setOpenCharts(ids => ids.at(-1) === id ? ids : [...ids.filter(i => i !== id), id]);
  }
  function hideChart(id: MetricId) {
    setOpenCharts(ids => ids.filter(i => i !== id));
  }
  const targetRect = draggingId ? layout?.[draggingId] : null;
  const compact = boardSize.width > 0 && boardSize.width < 1020;
  const visible = metrics.filter(metric => widgets.includes(metric.id));
  const cards = compact ? visible.sort((a, b) => slots[a.id] - slots[b.id]) : visible;

  return (
    <div
      ref={boardRef}
      className="home-marketplace-board"
      data-compact={compact}
      aria-label="Финансовые показатели маркетплейсов"
    >
      {!compact && draggingId && targetRect && (
        <div
          className={"home-marketplace-drop-slot home-marketplace-drop-slot--" + draggingId}
          style={{
            width: targetRect.width,
            height: targetRect.height,
            transform: "translate3d(" + targetRect.x + "px, " + targetRect.y + "px, 0)",
          }}
          aria-hidden="true"
        />
      )}

      {(layout || compact) && cards.map(metric => {
        const id = metric.id;
        const dimensions = resize?.id === id ? resize.rect : layout && tile(id, layout);
        const isDragging = draggingId === id;
        const isResizing = resize?.id === id;
        const position = isDragging && dragPosition ? dragPosition : dimensions;
        const period = periods[id];
        const invalid = accessError || periodError(period, yesterday);
        const data = summaries.get(id);
        const chartIndex = openCharts.indexOf(id);
        const brand = (
          <div className="home-marketplace-card-brand">
            {id === "all" ? (
              <span className="home-marketplace-ip-badge" aria-hidden="true">ИП</span>
            ) : (
              <WorkspaceMarketplaceLogo
                kind={id as MarketplaceKind}
                className="home-marketplace-metric-logo"
              />
            )}
            <strong>{metric.title}</strong>
          </div>
        );
        return (
          <div key={id} className="home-metric-group">
            <article
              className={
                "home-marketplace-metric-card home-marketplace-metric-card--" + id +
                (isDragging ? " home-marketplace-metric-card--dragging" : "") +
                (isResizing ? " home-marketplace-metric-card--resizing" : "")
              }
              style={!compact && dimensions && position ? pixelStyle({ ...dimensions, ...position }, boardSize) : undefined}
            >
              <div
                className="home-marketplace-card-header"
                onPointerDown={compact || cards.length === 1 ? undefined : event => startDrag(event, id)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                {brand}
                <PeriodPicker variant="card" key={yesterday} label={metric.title} period={period} yesterday={yesterday}
                  disabled={!ready || !!accessError} onChange={range => changePeriod(id, range)} />
              </div>
              <div className="home-marketplace-card-metrics" aria-live="polite">
                {invalid || !data || typeof data === "string" ? (
                  <div className="home-marketplace-status">
                    {invalid || (data === "failed" ? <>
                      Не удалось загрузить данные. <button type="button" onClick={retry}>Повторить</button>
                    </> : "Загрузка…")}
                  </div>
                ) : <>
                  <div className="home-marketplace-card-metric">
                    <span>Выручка, ₽</span>
                    <strong title={formatRubles(data.revenue)}>{formatRubles(data.revenue)}</strong>
                  </div>
                  <div className="home-marketplace-card-metric home-marketplace-card-metric--profit">
                    <span>Прибыль от продаж, ₽</span>
                    <strong title={formatRubles(data.profit)}>{formatRubles(data.profit)}</strong>
                    {data.note && <small>{data.note}</small>}
                  </div>
                </>}
              </div>
              <button type="button" className="home-chart-toggle" aria-expanded={chartIndex >= 0}
                title={chartIndex >= 0 ? "Скрыть график" : "Показать график"}
                aria-label={"График · " + metric.title} disabled={!!accessError}
                onClick={() => chartIndex >= 0 ? hideChart(id) : showChart(id)}>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                  strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.5 2.5v15h15M5 13l4-5 3 2.5 5-6" />
                </svg>
              </button>
              {!compact && ([
                ["left", "Слева"],
                ["right", "Справа"],
                ["top", "Сверху"],
                ["bottom", "Снизу"],
                ["top-left", "Сверху слева"],
                ["top-right", "Сверху справа"],
                ["bottom-left", "Снизу слева"],
                ["bottom-right", "Снизу справа"],
              ] as const).map(([edge, label]) => (
                <span
                  key={edge}
                  className={"home-marketplace-resize-handle home-marketplace-resize-handle--" + edge}
                  role="separator"
                  tabIndex={0}
                  aria-label={"Изменить размер " + label.toLowerCase() + ": " + metric.title}
                  onPointerDown={event => startResize(event, id, edge)}
                  onPointerMove={moveResize}
                  onPointerUp={endResize}
                  onPointerCancel={endResize}
                  onKeyDown={event => resizeWithKeyboard(event, id, edge)}
                />
              ))}
            </article>
            {chartIndex >= 0 && !accessError && (
              <HomeFinanceChart id={id} title={metric.title} brand={brand} scope={scope}
                period={period} results={results} invalid={invalid} retry={retry}
                ready={!!data && typeof data !== "string"} failed={data === "failed"}
                board={boardSize} compact={compact} card={layout ? tile(id, layout) : undefined} layer={chartIndex}
                raise={() => showChart(id)} close={() => hideChart(id)} />
            )}
          </div>
        );
      })}
    </div>
  );
}
