export const STAGE_STATES = ["pending", "running", "waiting", "failed", "complete"];
export const QUEUE_STATES = ["pending", "waiting", "failed"];
export function validDay(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}
export function shiftDay(day, offset) {
  return new Date(Date.parse(day + "T00:00:00Z") + offset * 86400000).toISOString().slice(0,10);
}
export function validTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
export function journalHealth(report, day, nowMs, routes) {
  if (!report || !validDay(report.day) || !report.stages ||
      typeof report.stages !== "object" || Array.isArray(report.stages)) return "invalid";
  if (!validTime(report.checkedAt)) return "invalid";
  if (report.day !== day) return "old_cycle";
  if (!routes.every(route => STAGE_STATES.includes(report.stages[route]?.state))) return "incomplete";
  const age = nowMs - Date.parse(report.checkedAt);
  if (age < 0) return "clock";
  return age < 420000 ? "fresh" : "stale";
}
export function priorityWindow(now) {
  const local = (now.getUTCHours()*60 + now.getUTCMinutes() + 420) % 1440;
  return local >= 480 && local < 1430;
}
/**
 * Select only eligible canonical stages. The existing runner remains the sole
 * executor and enforces provider limits, dependencies and its durable ledger.
 * @param {{id:string, stages:{route:string,state:string,canQueue:boolean}[]}[]} groups
 * @param {string} action
 * @param {string} selector
 * @returns {string[]}
 */
export function commandRoutes(groups, action, selector) {
  if (!["start_all","start_market","start_stage","retry_failed","retry"].includes(action)) return [];
  return [...new Set(groups.flatMap(group => {
    if (action === "start_market" && group.id !== selector) return [];
    return group.stages.filter(stage =>
      stage.canQueue && QUEUE_STATES.includes(stage.state) &&
      (!(action === "start_stage" || action === "retry") || stage.route === selector) &&
      (!(action === "retry_failed" || action === "retry") || ["failed","waiting"].includes(stage.state))
    ).map(stage => stage.route);
  }))];
}
