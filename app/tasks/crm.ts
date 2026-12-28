import { createClient } from "../../lib/supabase/client";
import { markTaskClient } from "@/lib/usage/client";
export type Member = { id: string; name: string; department: string };
export type Step = { title: string; done: boolean };
export type Level = "current" | "urgent" | "critical";
export type Task = {
  id: string;
  task_number: number;
  title: string;
  urgency: Level;
  description: string;
  comment: string;
  created_by: string;
  creator_name: string;
  created_department: string;
  target_department: string;
  assignee_id: string | null;
  assignee_name: string | null;
  taken_by: string | null;
  status: "not_started" | "in_progress" | "completed";
  phase: "paused" | "review" | null;
  due_at: string | null;
  updated_at: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  cancelled_at: string | null;
  remind_minutes: number;
  repeat_days: number;
  helpers: string[];
  followers: string[];
  checklist: Step[];
  related_label: string | null;
  related_path: string | null;
  previous_task: string | null;
};
export type Context = {
  user_id: string;
  department: string;
  mode: "work" | "admin";
  members: Member[];
  tasks: Task[];
};
export type LinkInfo = { path: string; label: string; title?: string; participantIds?: string[] };
export type Activity = {
  id: number;
  kind: "file" | "comment" | "event";
  actor: string;
  created_at: string;
  body: string;
  path: string | null;
};
export const departments: Record<string, string> = {
  admin: "Администрирование",
  analyst: "Аналитика",
  procurement: "Закуп",
  ved: "ВЭД",
  marketing: "Маркетинг",
  manager: "Руководство",
  "category_manager:ozon": "КМ Ozon",
  "category_manager:wildberries": "КМ Wildberries",
  "category_manager:yandex_market": "КМ Яндекс Маркет",
  category_manager: "Все КМ",
};
export const levels = { current: "Обычный", urgent: "Средний", critical: "Высокий" };
export const stages = {
  not_started: "Новая",
  in_progress: "В работе",
  paused: "На паузе",
  review: "На проверке",
  completed: "Завершена",
  cancelled: "Отменена",
};
export type Stage = keyof typeof stages;
export function stage(t: Task): Stage {
  return t.cancelled_at ? "cancelled" : t.phase || t.status;
}
export const active = (t: Task) => !t.cancelled_at && t.status !== "completed";
export const inDept = (d: string, target: string) =>
  d === target || (target === "category_manager" && d.startsWith("category_manager:"));
export const mine = (t: Task, ctx: Context) =>
  t.assignee_id === ctx.user_id || t.helpers.includes(ctx.user_id);
export const performer = (t: Task, c: Context) =>
  inDept(c.department, t.target_department) && (c.mode === "admin" || t.taken_by === c.user_id);
export const assignee = (t: Task) =>
  t.target_department === "admin" ? "Администраторы" : t.assignee_name || "Не назначен";
export const dateKey = (value: string | number) =>
  new Date(new Date(value).getTime() + 7 * 3600000).toISOString().slice(0, 16);
export const day = (v: string | number) => dateKey(v).slice(0, 10);
export const stamp = (v: string | null) =>
  v ? day(v).split("-").reverse().join(".") + " · " + dateKey(v).slice(11) : "Без срока";
export const iso = (s: string) => (s ? new Date(s + ":00+07:00").toISOString() : null);
export const late = (t: Task, now: number) => active(t) && !!t.due_at && Date.parse(t.due_at) < now;
export function dueText(t: Task, now: number) {
  if (!t.due_at) return "Без срока";
  const key = day(t.due_at);
  return (
    (key === day(now)
      ? "Сегодня"
      : key === day(now + 86400000)
        ? "Завтра"
        : key.split("-").reverse().join(".")) +
    " · " +
    dateKey(t.due_at).slice(11)
  );
}
export const operations = {
  take: "Взять в работу",
  pause: "Приостановить",
  resume: "Возобновить",
  review: "На проверку",
  return: "Вернуть на доработку",
  accept: "Принять",
  finish: "Завершить",
  cancel: "Отменить задачу",
};
export type Op = keyof typeof operations;
export function moves(t: Task, c: Context): Partial<Record<Stage, Op>> {
  const m: Partial<Record<Stage, Op>> = {};
  if (!active(t)) return m;
  if (
    stage(t) === "not_started" &&
    inDept(c.department, t.target_department) &&
    (!t.assignee_id || t.assignee_id === c.user_id)
  )
    m.in_progress = "take";
  if (performer(t, c)) {
    if (stage(t) === "in_progress") {
      if (t.created_by === c.user_id && t.taken_by === c.user_id) m.completed = "finish";
      else m.review = "review";
      m.paused = "pause";
    }
    if (t.phase === "paused") m.in_progress = "resume";
  }
  if (t.created_by === c.user_id) {
    if (t.phase === "review") {
      m.completed = "accept";
      m.in_progress = "return";
    }
    m.cancelled = "cancel";
  }
  return m;
}
export async function api<T>(
  mode: string,
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const request = createClient().rpc("workspace_tasks_crm", {
    p_mode: mode,
    p_action: action,
    p_payload: payload,
  });
  const completed=markTaskClient(request, action);
  const r = await request;
  if (r.error)
    throw new Error(
      r.error.code === "P0001" || r.error.code === "42501"
        ? r.error.message
        : "Не удалось выполнить действие. Проверьте подключение и обновите список.",
    );
  completed?.();
  return r.data as T;
}
export function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function remember(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export const errorText = (err: unknown) =>
  err instanceof Error ? err.message : "Не удалось загрузить данные";
export const bucket = "panda-task-files";
export async function attach(ctx: Context, id: string, file: File) {
  if (file.size > 20 * 1024 * 1024) throw Error("Максимальный размер файла — 20 МБ");
  const path = id + "/" + ctx.user_id + "/" + crypto.randomUUID();
  const { error } = await createClient()
    .storage.from(bucket)
    .upload(path, file, { contentType: "application/octet-stream" });
  if (error) throw Error("Файл не загружен. Проверьте доступ и размер.");
  await api(ctx.mode, "file", { id, body: file.name, path });
}
export const tabs = {
  mine: "Мои задачи",
  team: "Мой отдел",
  sent: "Поставленные мной",
  watch: "Наблюдаю",
  done: "Завершённые",
  notes: "Заметки",
};
export type Tab = keyof typeof tabs;
export function matchesTab(t: Task, k: Tab, c: Context) {
  switch (k) {
    case "mine":
      return mine(t, c);
    case "team":
      return inDept(c.department, t.target_department);
    case "watch":
      return t.followers.includes(c.user_id);
    case "sent":
      return t.created_by === c.user_id;
    case "done":
      return stage(t) === "completed";
    default:
      return false;
  }
}
export const blank = {
  q: "",
  owner: "",
  person: "",
  dept: "",
  level: "",
  status: "",
  from: "",
  to: "",
  dueFrom: "",
  dueTo: "",
  object: "",
  metric: "",
  sort: "due",
};
export type Filters = typeof blank;
export function filterTasks(tasks: Task[], f: Filters, now: number) {
  const match = (v: string, term: string) => v.toLowerCase().includes(term.trim().toLowerCase());
  return tasks
    .filter((t) => {
      const obj = [t.related_label, t.related_path].join(" ");
      return (
        (!f.owner || f.owner === t.created_by) &&
        (!f.person || f.person === (t.assignee_id || "none") || t.helpers.includes(f.person)) &&
        (!f.dept || t.target_department === f.dept) &&
        (!f.level || f.level === t.urgency) &&
        (!f.status || stage(t) === f.status) &&
        (!f.from || day(t.created_at) >= f.from) &&
        (!f.to || day(t.created_at) <= f.to) &&
        (!f.dueFrom || (t.due_at && day(t.due_at) >= f.dueFrom)) &&
        (!f.dueTo || (t.due_at && day(t.due_at) <= f.dueTo)) &&
        match(obj, f.object) &&
        match(
          [t.title, t.description, t.comment, t.task_number, t.creator_name, t.assignee_name, obj].join(" "),
          f.q,
        ) &&
        (!f.metric || metric(t, f.metric, now))
      );
    })
    .sort((a, b) =>
      f.sort === "new"
        ? b.created_at.localeCompare(a.created_at)
        : f.sort === "priority"
          ? Object.keys(levels).indexOf(b.urgency) - Object.keys(levels).indexOf(a.urgency)
          : f.sort === "name"
            ? a.title.localeCompare(b.title, "ru")
            : (a.due_at || "z").localeCompare(b.due_at || "z"),
    );
}
export function metric(t: Task, m: string, now: number) {
  return m === "late"
    ? late(t, now)
    : m === "today"
      ? active(t) && !!t.due_at && day(t.due_at) === day(now)
      : stage(t) === m;
}
