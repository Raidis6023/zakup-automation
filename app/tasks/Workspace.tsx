"use client";

import { DateField } from "@/app/ui/WorkspaceDateFields";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type DragEvent } from "react";
import {
  active,
  api,
  assignee,
  blank,
  day,
  departments,
  dueText,
  errorText,
  filterTasks,
  iso,
  late,
  levels,
  matchesTab,
  metric,
  moves,
  remember,
  stage,
  stages,
  stored,
  tabs,
  type Context,
  type Filters,
  type Stage,
  type Tab,
  type Task,
  dateKey,
} from "./crm";
import { TaskComposer } from "./TaskComposer";
import { TaskDetails } from "./TaskDetails";
import "./crm.css";

const views = ["Список", "Канбан", "Календарь", "Аналитика"];
const metrics = [
  ["late", "Просрочено", "M12 7v6m0 3v1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0"],
  ["today", "На сегодня", "M3 5h18v16H3zM3 10h18M8 3v4m8-4v4M8 15h3"],
  ["in_progress", "В работе", "M21 12a9 9 0 1 1-9-9m0 4v5l4 2M16 4l3 2"],
  ["completed", "Завершено", "M21 11v1a9 9 0 1 1-5-8M8 11l4 4 10-11"],
];
const keys = Object.keys(stages) as Stage[];
type Saved = { tab: Tab; view: string; filters: Filters; month: string };
type SavedViews = Record<string, Saved>;
function Select({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  change: (v: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => change(e.target.value)}>
        <option value="">Все</option>
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}
function Card({ t, open, now, drag }: { t: Task; open: (id: string) => void; now: number; drag?: boolean }) {
  const who = assignee(t);
  return (
    <button
      type="button"
      className="crm-row"
      draggable={drag}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", t.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => open(t.id)}
    >
      <span className="crm-main">
        <strong>{t.title}</strong>
        <small>
          №{t.task_number} · {departments[t.target_department]}
          {t.related_label && " · " + t.related_label}
          {t.checklist.length > 0 &&
            " · ✓ " + t.checklist.filter((x) => x.done).length + "/" + t.checklist.length}
        </small>
      </span>
      <span className="crm-priority" data-priority={t.urgency}>
        {levels[t.urgency]}
      </span>
      <span className="crm-person">
        <i aria-hidden>
          {t.assignee_name && t.target_department !== "admin"
            ? who
                .split(" ")
                .map((x) => x[0])
                .join("")
                .slice(0, 2)
            : "—"}
        </i>
        {who}
      </span>
      <span className={late(t, now) ? "crm-late" : ""}>{dueText(t, now)}</span>
      <span className="crm-stage" data-stage={stage(t)}>
        {stages[stage(t)]}
      </span>
    </button>
  );
}
function Analytics({ rows, now }: { rows: Task[]; now: number }) {
  const groups = new Map<string, Task[]>();
  for (const t of rows) {
    const name = assignee(t);
    const key = t.assignee_id && t.target_department !== "admin" ? t.assignee_id : name;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return (
    <section className="crm-report">
      <h3>Нагрузка по исполнителям</h3>
      <small>По доступным задачам с учётом фильтров. Соисполнители не учитываются дважды.</small>
      {Array.from(groups).map(([id, tasks]) => {
        const live = tasks.filter(active);
        const done = tasks.filter((t) => stage(t) === "completed");
        return (
          <div key={id}>
            <strong>{assignee(tasks[0])}</strong>
            <progress value={done.length} max={tasks.length} />
            <span>Открыто · {live.length}</span>
            <span className="crm-late">Просрочено · {live.filter((t) => late(t, now)).length}</span>
            <span>Завершено · {done.length}</span>
            <span>
              В срок ·{" "}
              {
                done.filter(
                  (t) => t.due_at && t.finished_at && Date.parse(t.finished_at) <= Date.parse(t.due_at),
                ).length
              }
            </span>
          </div>
        );
      })}
    </section>
  );
}
export default function Workspace({
  ctx,
  refresh,
  notes,
  noteCount,
}: {
  ctx: Context;
  refresh: () => void;
  notes: ReactNode;
  noteCount: number;
}) {
  const key = "panda:crm:" + ctx.user_id + ":" + ctx.mode;
  const [now, setNow] = useState(() => Date.now());
  const [prefs, setPrefs] = useState<Saved>(() =>
    stored(key, { tab: "team", view: views[0], filters: blank, month: day(now).slice(0, 7) }),
  );
  const { tab, view, filters: f, month } = prefs;
  const [saved, save] = useState<SavedViews>(() => stored(key + ":views", {}));
  const [filtersOpen, toggle] = useState(false),
    [viewName, nameView] = useState(""),
    [creating, create] = useState(false);
  const [selected, select] = useState(() => new URL(location.href).searchParams.get("task") || "");
  const [returning, setReturn] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [collapsed, collapse] = useState<string[]>([]);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollKey = key + ":" + tab + ":" + view;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    el.scrollTop = stored(scrollKey, 0);
    return () => {
      remember(scrollKey, el.scrollTop);
    };
  }, [scrollKey]);
  useEffect(() => {
    remember(key, prefs);
  }, [key, prefs]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  function patch(change: Partial<Saved>) {
    setPrefs((p) => ({ ...p, ...change }));
  }
  function filter(change: Partial<Filters>) {
    patch({ filters: { ...f, ...change } });
    collapse([]);
  }
  function open(id: string, ret = false) {
    setReturn(ret);
    select(id);
    const url = new URL(location.href);
    if (id) url.searchParams.set("task", id);
    else url.searchParams.delete("task");
    window.history.replaceState(null, "", url);
  }
  const picked = ctx.tasks.find((x) => x.id === selected);
  const pool = ctx.tasks.filter((t) => matchesTab(t, tab, ctx));
  const scope = filterTasks(pool, { ...f, metric: "" }, now);
  const rows = scope.filter((t) =>
    f.metric
      ? metric(t, f.metric, now)
      : f.status || tab === "done" || view === "Канбан" || view === "Аналитика"
        ? true
        : active(t),
  );
  const count = (k: Tab) =>
    k === "notes"
      ? noteCount
      : ctx.tasks.filter((t) => matchesTab(t, k, ctx) && (k === "done" || active(t))).length;
  const labels = Object.fromEntries(ctx.members.map((x) => [x.id, x.name]));
  const filtersCount = Object.entries(f).filter(
    ([k, v]) => k !== "sort" && k !== "q" && k !== "metric" && v,
  ).length;
  const first = new Date(month + "-01T00:00:00Z");
  const start = first.getTime() - ((first.getUTCDay() + 6) % 7) * 86400000;
  function shift(delta: number) {
    first.setUTCMonth(first.getUTCMonth() + delta);
    patch({ month: first.toISOString().slice(0, 7) });
  }
  async function drop(e: DragEvent, target: Stage | "date", date?: string) {
    e.preventDefault();
    if (busy) return;
    const t = rows.find((x) => x.id === e.dataTransfer.getData("text/plain"));
    if (!t) return;
    const action =
      target === "date" ? (t.created_by === ctx.user_id && active(t) ? "due" : null) : moves(t, ctx)[target];
    if (!action) {
      setError("Перенос недоступен. Откройте карточку, чтобы увидеть разрешённые действия.");
      return;
    }
    if (action === "return") {
      open(t.id, true);
      return;
    }
    if (action === "cancel") {
      open(t.id);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(ctx.mode, action, {
        id: t.id,
        version: t.updated_at,
        due_at: date ? iso(date + "T" + (t.due_at ? dateKey(t.due_at).slice(11) : "18:00")) : null,
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }
  const card = (t: Task) => (
    <Card key={t.id} t={t} now={now} open={(id) => open(id)} drag={view === "Канбан"} />
  );
  const group = (t: Task) =>
    !active(t)
      ? stages[stage(t)]
      : late(t, now)
        ? "Просроченные"
        : !t.due_at
          ? "Без срока"
          : day(t.due_at) === day(now)
            ? "Сегодня"
            : "Предстоящие";
  const groups =
    f.sort === "due"
      ? ["Просроченные", "Сегодня", "Предстоящие", "Без срока", "Завершена", "Отменена"]
      : ["Результаты"];
  const dayMap = new Map<string, Task[]>();
  for (const t of rows) {
    const d = t.due_at ? day(t.due_at) : "";
    dayMap.set(d, [...(dayMap.get(d) ?? []), t]);
  }
  function dateCard(t: Task) {
    return (
      <button
        key={t.id}
        aria-description={t.title + " · " + assignee(t)}
        draggable={active(t) && t.created_by === ctx.user_id}
        onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
        onClick={() => open(t.id)}
        data-priority={t.urgency}
      >
        {t.title}
      </button>
    );
  }
  return (
    <section className="pcrm crm-board" aria-label="Управление задачами">
      <div className="crm-toolbar">
        <nav aria-label="Разделы задач">
          {(Object.keys(tabs) as Tab[]).map((k) => (
            <button
              key={k}
              aria-pressed={tab === k}
              onClick={() => {
                patch({ tab: k, filters: { ...blank, sort: f.sort } });
                collapse([]);
              }}
            >
              {tabs[k]} <b>{count(k)}</b>
            </button>
          ))}
        </nav>
        <button className="primary" onClick={() => create(true)}>
          ＋ Создать задачу
        </button>
      </div>
      {tab === "notes" ? (
        notes
      ) : (
        <>
          <div className="crm-metrics">
            {metrics.map(([k, l, path]) => (
              <button
                key={k}
                data-metric={k}
                aria-pressed={f.metric === k}
                onClick={() => filter({ metric: f.metric === k ? "" : k })}
              >
                <span>
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path d={path} />
                  </svg>
                  {l}
                </span>
                <strong>{scope.filter((t) => metric(t, k, now)).length}</strong>
              </button>
            ))}
          </div>
          <div className="crm-toolbar">
            <div className="crm-line crm-tools">
              <label className="crm-search">
                <svg viewBox="0 0 24 24" aria-hidden>
                  <circle cx="10" cy="10" r="6.5" />
                  <path d="m15 15 6 6" />
                </svg>
                <input
                  type="search"
                  aria-label="Поиск задач"
                  placeholder="Название, номер, артикул…"
                  value={f.q}
                  onChange={(e) => filter({ q: e.target.value })}
                />
              </label>
              <button
                aria-expanded={filtersOpen}
                aria-pressed={filtersOpen || filtersCount > 0}
                onClick={() => toggle(!filtersOpen)}
              >
                Фильтры {filtersCount || ""}
              </button>
              <select
                aria-label="Сортировка"
                value={f.sort}
                onChange={(e) => filter({ sort: e.target.value })}
              >
                {Object.entries({
                  due: "По сроку",
                  new: "Сначала новые",
                  priority: "По приоритету",
                  name: "По названию",
                }).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              {(filtersCount > 0 || f.metric || f.q) && (
                <button onClick={() => filter(blank)}>Сбросить</button>
              )}
            </div>
            <div className="crm-switch">
              {views.map((k) => (
                <button key={k} aria-pressed={view === k} onClick={() => patch({ view: k })}>
                  {k}
                </button>
              ))}
            </div>
          </div>
          {filtersOpen && (
            <section className="crm-filter-panel">
              <div className="crm-filters">
                {(
                  [
                    ["person", "Исполнитель", { none: "Без исполнителя", ...labels }],
                    ["owner", "Постановщик", labels],
                    ["dept", "Отдел", departments],
                    ["level", "Приоритет", levels],
                    ["status", "Статус", stages],
                  ] as const
                ).map(([k, l, opts]) => (
                  <Select
                    key={k}
                    label={l}
                    options={opts}
                    value={f[k]}
                    change={(v) => filter({ [k]: v, metric: "" })}
                  />
                ))}
                {(
                  [
                    ["from", "Создана с"],
                    ["to", "Создана по"],
                    ["dueFrom", "Срок с"],
                    ["dueTo", "Срок по"],
                  ] as const
                ).map(([k, l]) => (
                  <label key={k}>
                    {l}
                    <DateField aria-label={l} value={f[k]} onChange={(e) => filter({ [k]: e.target.value })} />
                  </label>
                ))}
                <label>
                  Заказ или артикул
                  <input value={f.object} onChange={(e) => filter({ object: e.target.value })} />
                </label>
              </div>
              <div className="crm-line">
                <input
                  maxLength={60}
                  placeholder="Название подборки"
                  aria-label="Название подборки"
                  value={viewName}
                  onChange={(e) => nameView(e.target.value)}
                />
                <button
                  disabled={!viewName.trim()}
                  onClick={() => {
                    const next = { ...saved, [viewName.trim()]: prefs };
                    if (remember(key + ":views", next)) {
                      save(next);
                      nameView("");
                    } else setError("Не удалось сохранить подборку");
                  }}
                >
                  Сохранить подборку
                </button>
                {Object.entries(saved).map(([n, p]) => (
                  <span key={n}>
                    <button onClick={() => setPrefs(p)}>{n}</button>
                    <button
                      aria-label={"Удалить подборку " + n}
                      onClick={() => {
                        const next = { ...saved };
                        delete next[n];
                        save(next);
                        remember(key + ":views", next);
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </section>
          )}
          {error && (
            <p role="alert">
              {error} <button onClick={() => setError("")}>Закрыть</button>
            </p>
          )}
          <div ref={scroll} className="crm-scroll" key={scrollKey}>
            {view === "Список" && rows.length > 0 && (
              <div className="crm-list">
                <div className="crm-columns">
                  {["Задача", "Приоритет", "Исполнитель", "Срок · КРСК", "Статус"].map((x) => (
                    <span key={x}>{x}</span>
                  ))}
                </div>
                {groups.map((g) => {
                  const items = rows.filter((t) => groups.length === 1 || group(t) === g);
                  if (g === "Без срока") return items.map(card);
                  return items.length ? (
                    <section key={g}>
                      <button
                        className="crm-group"
                        aria-expanded={!collapsed.includes(g)}
                        onClick={() =>
                          collapse(
                            collapsed.includes(g) ? collapsed.filter((x) => x !== g) : [...collapsed, g],
                          )
                        }
                      >
                        {collapsed.includes(g) ? "›" : "⌄"} {g} · {items.length}
                      </button>
                      {!collapsed.includes(g) && items.map(card)}
                    </section>
                  ) : null;
                })}
              </div>
            )}
            {view === "Канбан" && (
              <div className="crm-kanban">
                {keys.map((k) => {
                  const items = rows.filter((t) => stage(t) === k);
                  return (
                    <section key={k} onDragOver={(e) => e.preventDefault()} onDrop={(e) => void drop(e, k)}>
                      <h4>
                        <span className="crm-stage" data-stage={k}>
                          {stages[k]}
                        </span>{" "}
                        {items.length}
                      </h4>
                      {items.map(card)}
                    </section>
                  );
                })}
              </div>
            )}
            {view === "Календарь" && (
              <div className="crm-calendar">
                <div className="crm-line">
                  <button onClick={() => shift(-1)} aria-label="Прошлый месяц">
                    ‹
                  </button>
                  <strong>
                    {first.toLocaleDateString("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" })}
                  </strong>
                  <button onClick={() => shift(1)} aria-label="Следующий месяц">
                    ›
                  </button>
                  <button onClick={() => patch({ month: day(now).slice(0, 7) })}>Сегодня</button>
                </div>
                <div className="crm-month">
                  {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((x) => (
                    <b key={x}>{x}</b>
                  ))}
                  {Array.from({ length: 42 }, (_, i) => {
                    const d = day(start + i * 86400000);
                    return (
                      <section
                        key={d}
                        data-today={d === day(now)}
                        data-out={!d.startsWith(month)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => void drop(e, "date", d)}
                      >
                        <b>{Number(d.slice(-2))}</b>
                        {dayMap.get(d)?.map(dateCard)}
                      </section>
                    );
                  })}
                </div>
                {dayMap.has("") && (
                  <>
                    <h4>Без срока</h4>
                    <div className="crm-unscheduled">{dayMap.get("")?.map(dateCard)}</div>
                  </>
                )}
              </div>
            )}
            {view === "Аналитика" && <Analytics rows={rows} now={now} />}
            {!rows.length && (
              <div className="crm-empty">
                <h3>{filtersCount || f.q || f.metric ? "Нет совпадений" : "Задач пока нет"}</h3>
                <button onClick={() => (filtersCount || f.q || f.metric ? filter(blank) : create(true))}>
                  {filtersCount || f.q || f.metric ? "Сбросить фильтры" : "Создать задачу"}
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {creating && (
        <TaskComposer
          ctx={ctx}
          onClose={() => create(false)}
          onSaved={(id) => {
            create(false);
            refresh();
            open(id);
          }}
        />
      )}
      {selected && !picked && (
        <p role="status">
          Задача недоступна или ещё загружается. <button onClick={() => open("")}>Закрыть</button>
        </p>
      )}
      {picked && (
        <TaskDetails
          key={picked.id}
          ctx={ctx}
          t={picked}
          refresh={refresh}
          initialReturn={returning}
          onClose={() => open("")}
        />
      )}
    </section>
  );
}
