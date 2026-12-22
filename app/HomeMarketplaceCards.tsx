"use client";

import { displayNumber } from "@/lib/number-display";
import {
  useEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { DateField } from "./ui/WorkspaceDateFields";
import { initialPeriods, useHomeReports, type PeriodMap } from "./home-finance";
import { periodError, type Period } from "./manager/report";
import WorkspaceMarketplaceLogo from "./WorkspaceMarketplaceLogos";
import HomeFinanceChart from "./HomeFinanceChart";
import HomeIdlePanda from "./HomeIdlePanda";
import { observeWorkspaceGeometry } from "./ui/sidebar-motion";
import {
  METRIC_IDS, DEFAULT_SLOTS, DEFAULT_SIZES,
  COLUMN_COUNT, CARD_GAP, CARD_HEIGHT, ROW_STEP, minimumCardWidth, migrateSlot,
  baseCardWidth, slotPosition, assistantReserve, collides, planCardLayout,
  resizeCardRectangle,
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
};

const SLOTS_STORAGE_KEY = "workspace-home-marketplace-card-slots-v2";
const SIZES_STORAGE_KEY = "workspace-home-marketplace-card-sizes-v1";
const PERIOD_STORAGE_KEY = "workspace-home-marketplace-periods-v2";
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
        Number.isFinite(item.widthUnits) && item.widthUnits >= 0.5 && item.widthUnits <= 5 &&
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

function readSavedPeriods(): Partial<PeriodMap> {
  try {
    return JSON.parse(window.localStorage.getItem(PERIOD_STORAGE_KEY) || "{}") ?? {};
  } catch { return {}; }
}

function store(key: string, value: unknown) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Preferences remain functional if local storage is disabled. */ }
}

function swapSlot(slots: SlotMap, id: MetricId, destination: number): SlotMap {
  const currentSlot = slots[id];
  const occupant = METRIC_IDS.find(other => other !== id && slots[other] === destination);
  const next = { ...slots, [id]: destination };
  if (occupant) next[occupant] = currentSlot;
  return next;
}

export default function HomeMarketplaceCards({ yesterday, accessError, scope, widgets }: {
  widgets: readonly MetricId[];
  scope: string;
  yesterday: string;
  accessError: string;
}) {
  const boardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const [openCharts, setOpenCharts] = useState<MetricId[]>([]);
  const sizesRef = useRef<SizeMap>(DEFAULT_SIZES);
  const originsRef = useRef<CardOrigins>({});

  const [slots, setSlots] = useState<SlotMap>(DEFAULT_SLOTS);
  const [sizes, setSizes] = useState<SizeMap>(DEFAULT_SIZES);
  const [origins, setOrigins] = useState<CardOrigins>({});
  const [saved, setSaved] = useState<Partial<PeriodMap> | null>(null);
  const [periods, setPeriods] = useState(() => initialPeriods(yesterday));
  const { summaries, results, retry } = useHomeReports(saved && !accessError ? periods : null, yesterday, widgets);
  const [boardSize, setBoardSize] = useState({ width: 0, height: 0, viewportWidth: 0 });
  const [draggingId, setDraggingId] = useState<MetricId | null>(null);
  const [dragPosition, setDragPosition] = useState<Position | null>(null);
  const [resizingId, setResizingId] = useState<MetricId | null>(null);

  useEffect(() => {
    const savedSlots = readSavedSlots();
    const savedSizes = readSavedSizes();
    const savedPeriods = readSavedPeriods();
    const savedOrigins = readSavedOrigins();
    originsRef.current = savedOrigins;
    setOrigins(savedOrigins);
    if (savedSlots) setSlots(savedSlots);
    if (savedSizes) { setSizes(savedSizes); sizesRef.current = savedSizes; }
    setSaved(savedPeriods);
    setPeriods(initialPeriods(yesterday, savedPeriods));
  }, [yesterday]);

  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    function measure() {
      if (!board) return;
      const next = {
        width: board.clientWidth,
        height: board.clientHeight,
        viewportWidth: window.innerWidth,
      };
      setBoardSize(current =>
        current.width === next.width && current.height === next.height &&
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

  function changePeriod(id: MetricId, field: keyof Period, value: string) {
    const range = { ...periods[id], [field]: value };
    if (range.from > range.to) range[field === "from" ? "to" : "from"] = value;
    setPeriods({ ...periods, [id]: range });
    if (!periodError(range, yesterday)) {
      const next = { ...saved, [id]: range };
      setSaved(next);
      store(PERIOD_STORAGE_KEY, next);
    }
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>, id: MetricId) {
    if (!event.isPrimary || event.button !== 0 || resizingId || !layout) return;
    // Controls are not drag handles.
    if ((event.target as HTMLElement).closest("button, .home-marketplace-period-control")) return;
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
      if (reserve.x >= actual.width + CARD_GAP) {
        position.x = Math.min(position.x, reserve.x - actual.width - CARD_GAP);
      } else {
        position.y = Math.min(position.y, reserve.y - actual.height - CARD_GAP);
      }
      position.y = Math.max(0, position.y);
    }
    drag.position = position;
    setDragPosition(position);
  }

  function anchors(placed: CardLayout, board: HTMLDivElement): CardOrigins {
    return Object.fromEntries(METRIC_IDS.map(id => [id, {
      x: placed[id].x / board.clientWidth,
      y: placed[id].y / board.clientHeight,
    }]));
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const board = boardRef.current;
    if (!drag) return;
    const position = drag.position;
    if (board && layout && position && event.type === "pointerup") {
      // Snap only after release. During a drag the layout and its shadow stay put.
      const rows = 1 + Math.floor((board.clientHeight - layout[drag.id].height) / ROW_STEP);
      const candidates = Array.from({ length: rows * COLUMN_COUNT }, (_, slot) => {
        const { x, y } = slotPosition(slot, cardWidth);
        return { slot, x, y, distance: Math.hypot(x - position.x, y - position.y) };
      }).sort((a, b) => a.distance - b.distance);
      for (const { slot, x, y } of candidates) {
        const nextSlots = swapSlot(slots, drag.id, slot);
        const pinned = anchors(layout, board);
        const other = METRIC_IDS.find(id => id !== drag.id && slots[id] === slot);
        if (other) pinned[other] = pinned[drag.id];
        pinned[drag.id] = { x: x / board.clientWidth, y: y / board.clientHeight };
        const placed = planCardLayout(
          nextSlots, requestedLayout ? sizes : DEFAULT_SIZES,
          board.clientWidth, board.clientHeight, window.innerWidth, pinned, drag.id,
        );
        if (!placed) continue;
        originsRef.current = anchors(placed, board);
        setOrigins(originsRef.current);
        store(ORIGINS_STORAGE_KEY, originsRef.current);
        setSlots(nextSlots);
        store(SLOTS_STORAGE_KEY, nextSlots);
        break;
      }
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDraggingId(null);
    setDragPosition(null);
  }

  function applyRectangle(id: MetricId, rect: CardRectangle) {
    const board = boardRef.current;
    if (!board || cardWidth <= 0) return;
    const nextSizes: SizeMap = {
      ...sizesRef.current,
      [id]: {
        widthUnits: rect.width / cardWidth,
        height: rect.height,
      },
    };
    const nextOrigins: CardOrigins = {
      ...originsRef.current,
      [id]: {
        x: rect.x / board.clientWidth,
        y: rect.y / board.clientHeight,
      },
    };
    // Pin the resized rectangle first. Move neighbours to free slots;
    // reject only when there is no collision-free placement.
    const nextLayout = planCardLayout(
      slots, nextSizes, board.clientWidth, board.clientHeight, window.innerWidth,
      nextOrigins, id,
    );
    if (!nextLayout) return;
    sizesRef.current = nextSizes;
    originsRef.current = anchors(nextLayout, board);
    setSizes(nextSizes);
    setOrigins(originsRef.current);
  }

  function startResize(
    event: ReactPointerEvent<HTMLSpanElement>,
    id: MetricId,
    edge: ResizeEdge,
  ) {
    if (event.button !== 0 || !event.isPrimary || draggingId || !layout) return;
    event.preventDefault();
    event.stopPropagation();
    if (!requestedLayout) {
      sizesRef.current = DEFAULT_SIZES;
      originsRef.current = {};
      setSizes(DEFAULT_SIZES);
      setOrigins({});
    }
    resizeRef.current = {
      id, edge, startX: event.clientX, startY: event.clientY,
      original: { ...layout[id] },
    };
    setResizingId(id);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveResize(event: ReactPointerEvent<HTMLSpanElement>) {
    const active = resizeRef.current;
    const board = boardRef.current;
    if (!active || !board || cardWidth <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = resizeCardRectangle(
      active.original, active.edge,
      event.clientX - active.startX,
      event.clientY - active.startY,
      minimumCardWidth(cardWidth), board.clientWidth, board.clientHeight,
    );
    applyRectangle(active.id, next);
  }

  function endResize(event: ReactPointerEvent<HTMLSpanElement>) {
    if (!resizeRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    store(SIZES_STORAGE_KEY, sizesRef.current);
    store(ORIGINS_STORAGE_KEY, originsRef.current);
    resizeRef.current = null;
    setResizingId(null);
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
    const next = resizeCardRectangle(
      layout[id], edge, dx, dy,
      minimumCardWidth(cardWidth), boardSize.width, boardSize.height,
    );
    applyRectangle(id, next);
    store(SIZES_STORAGE_KEY, sizesRef.current);
    store(ORIGINS_STORAGE_KEY, originsRef.current);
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
        const dimensions = cards.length === 1 && layout ? { ...layout[id], x: 0, y: 0 } : layout?.[id];
        const isDragging = draggingId === id;
        const isResizing = resizingId === id;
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
              style={!compact && dimensions && position ? {
                width: dimensions.width,
                height: dimensions.height,
                transform: "translate3d(" + position.x + "px, " + position.y + "px, 0)",
              } : undefined}
            >
              <div
                className="home-marketplace-card-header"
                onPointerDown={compact || cards.length === 1 ? undefined : event => startDrag(event, id)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                {brand}
                <div className="home-marketplace-period-control" role="group" aria-label={"Период · " + metric.title}>
                  {(["from", "to"] as const).map(field => (
                    <div key={field} className="home-marketplace-date">
                      <span>{field === "from" ? "с" : "по"}</span>
                      <DateField variant="inline" required value={period[field]} max={yesterday}
                        disabled={!saved || !!accessError}
                        aria-label={(field === "from" ? "Начало периода · " : "Конец периода · ") + metric.title}
                        onChange={e => changePeriod(id, field, e.target.value)} />
                    </div>
                  ))}
                </div>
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
                board={boardSize} compact={compact} card={dimensions} layer={chartIndex}
                raise={() => showChart(id)} close={() => hideChart(id)} />
            )}
          </div>
        );
      })}
      <HomeIdlePanda />
    </div>
  );
}
