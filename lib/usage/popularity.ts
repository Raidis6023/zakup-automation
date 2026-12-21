import { MARKETPLACE_PAGE_ROUTES } from "../../app/ui/marketplace-navigation";
import { allowed, byId, catalog, type Market, type Tool } from "./catalog";
import { pages, routeTool } from "./routes";
import type { Filters, Period, Snapshot, UsageEvent } from "./report";

type WindowData = {
  access: Snapshot["access"];
  scoped: UsageEvent[];
  coverage: string;
  hasVisits: boolean;
};

// Use the same page codes as UsageObserver. Several URLs can identify one
// process, but the same report on two marketplaces has separate audiences.
const routes = [...Object.keys(pages), "/ved/orders/item", "/zakup/order/item",
  ...MARKETPLACE_PAGE_ROUTES.map(r => r.internalPath)];
const tracked = new Map<string, { tool: Tool; market: Market; modes: Set<string> }>();
for (const path of routes) {
  const route = routeTool(path);
  if (!route) continue;
  const { id, market, admin } = route;
  const tool = byId.get(id);
  if (!tool || tool.state === "disabled") continue;
  const key = id + ":" + market;
  const page = tracked.get(key) ?? { tool, market, modes: new Set<string>() };
  page.modes.add(admin ? "admin" : "work");
  tracked.set(key, page);
}

function measure(window: WindowData, filtered: boolean) {
  const byPage = new Map<string, UsageEvent[]>();
  for (const event of window.scoped) {
    const key = event.feature + ":" + event.market;
    const list = byPage.get(key);
    if (list) list.push(event);
    else byPage.set(key, [event]);
  }
  return (key: string, tool: Tool) => {
    const access = window.access.filter(a => allowed(tool, a.role, a.admin));
    const eligible = new Set(access.map(a => a.actor + a.day));
    const events = (byPage.get(key) ?? []).filter(e => eligible.has(e.actor + e.day));
    const visits = events.filter(e => e.stage === "visit" && e.action !== "command");
    const visitors = new Set(visits.map(e => e.actor)).size;
    const seen = new Set(events.filter(e => e.stage === "exposure").map(e => e.actor)).size;
    const audience = new Set(access.map(a => a.actor)).size;
    const hidden = filtered && (audience < 3 || visitors < 3);
    const measured = window.coverage === "ok" && window.hasVisits && audience > 0 && !hidden;
    const available = !hidden && !["before", "off"].includes(window.coverage);
    const count = (value: number) => available && (measured || value > 0) ? value : null;
    return {
      measured, hidden, audience,
      visitors: count(visitors), views: count(visits.reduce((n, e) => n + e.n, 0)),
      days: count(new Set(visits.map(e => e.day)).size),
      seen: filtered && seen < 3 ? null : count(seen),
      activity: events.some(e => e.stage !== "exposure"),
    };
  };
}

export function sectionPopularity(current: WindowData, previous: WindowData, p: Period, f: Filters, gaps: string[]) {
  const filtered = !!(f.role || f.mode || f.entry || f.market);
  const now = measure(current, filtered), before = measure(previous, filtered);
  const rows = [];
  for (const [key, { tool, market, modes }] of tracked) {
    if ((f.market && f.market !== market) || (f.section && f.section !== tool.section) ||
        (f.state && f.state !== tool.state) || (f.mode && !modes.has(f.mode))) continue;
    const a = now(key, tool), b = before(key, tool);
    const valid = a.measured && tool.state === "live" && !gaps.includes(tool.id);
    const comparable = valid && b.measured;
    // A missing menu link, other activity or a thin slice is not evidence
    // that the site can safely retire a process.
    const unused = valid && !filtered && !a.activity && !!a.seen;
    const dependency = tool.dependencies.length || catalog.some(t => t.dependencies.includes(tool.id));
    const review = unused && comparable && p.days >= 30 && !b.activity &&
      (a.seen ?? 0) >= 3 && (b.seen ?? 0) >= 3 &&
      !tool.critical && !dependency && tool.frequency === "Ежедневно";
    const reason = a.hidden ? "Малая группа" : tool.state !== "live" ? "Проверьте доступность" :
      !valid ? (a.audience || current.coverage !== "ok" ? "Недостаточно данных" : "Нет аудитории") :
      a.visitors ? "Есть посещения" : filtered ? "Выбран срез" :
      a.activity ? "Есть другие действия" : !a.seen ? "Нет показов входа" :
      tool.critical ? "Критичный процесс" : dependency ? "Есть связанные процессы" :
      tool.frequency !== "Ежедневно" ? "Редкая задача" : review ? "Два периода без действий" :
      b.activity ? "Ранее пользовались" : "Нужны два периода от 30 дней. За каждый вход должны увидеть хотя бы три человека";
    rows.push({
      id: tool.id, market, visitors: a.visitors, views: a.views, days: a.days, seen: a.seen,
      previous: comparable ? b.visitors : null, valid, unused, review, reason,
    });
  }
  rows.sort((a,b) => (b.visitors ?? -1) - (a.visitors ?? -1) || (b.views ?? -1) - (a.views ?? -1));
  const threshold = Math.max(3, rows.filter(r => r.valid)[2]?.visitors ?? 0);
  return rows.map(row => ({ ...row, popular: row.valid && (row.visitors ?? 0) >= threshold }));
}
