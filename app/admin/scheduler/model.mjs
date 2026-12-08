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
export function queueAcceptanceWindow(now) {
  const local = (now.getUTCHours()*60 + now.getUTCMinutes() + 420) % 1440;
  return local >= 245 && local < 1430;
}
/** An HTTP acceptance is separate from the runner's durable acknowledgement. */
export function commandAcknowledgement(id, control) {
  if (!/^\d{1,20}$/.test(id ?? "") || !/^\d{1,20}$/.test(control?.lastCommandId ?? "")) return "pending";
  if (control.lastCommandId === id) return "applied";
  return BigInt(control.lastCommandId) > BigInt(id) ? "superseded" : "pending";
}
/** Capabilities gate controls; queue safety never prevents an intentional pause. */
export function schedulerControls(data, {busy=false, failed=false, awaiting=false}={}) {
  const ready = !!data?.online && !!data.controlReady && !!data.queueAvailable;
  const idle = ready && !busy && !failed && !awaiting && !data.pendingControl;
  const pending = data?.groups?.flatMap(group => group.stages).filter(stage => stage.canQueue && !stage.queued) ?? [];
  const queue = idle && !data.blocked;
  return {
    queue,
    start: queue && data.capabilities?.start === true && (pending.length > 0 || data.paused === true),
    pause: idle && data.capabilities?.pause === true && data.paused === false,
    resume: idle && data.capabilities?.resume === true && data.paused === true,
    retry: queue && pending.some(stage => stage.canRetry),
  };
}
/** A reason for waiting, without predicting that the next attempt will succeed. */
export function stageWait(data, group, stage, nowMs=Date.now()) {
  if (["complete", "running", "unknown"].includes(stage.state)) return null;
  if (!data.online) return {kind:"offline"};
  if (data.blocked) return {kind:"blocked"};
  if (stage.isolated || (data.engineVersion!==8&&group.isolated)) return {kind:"isolated"};
  if (data.paused) return {kind:"paused"};
  if (!data.controlReady || !data.control?.available) return {kind:"control"};
  // A worker can also set this timestamp after an empty response (HTTP 200).
  if (validTime(stage.retryAt) && Date.parse(stage.retryAt) > nowMs) return {kind:"interval", at:stage.retryAt};
  const sharedYandexReports=["/api/agents/yandex-finance-cron","/api/agents/yandex-finance-campaigns-cron"];
  if (data.groups.some(row => row.stages.some(item => item.state==="running"&&(data.engineVersion!==8||item.lane===stage.lane||(sharedYandexReports.includes(item.route)&&sharedYandexReports.includes(stage.route)))))) return {kind:"busy"};
  const now = new Date(nowMs);
  if (!queueAcceptanceWindow(now)) return {kind:"closed"};
  if (priorityWindow(now)) {
    const retryAt = validTime(stage.updatedAt) ? Date.parse(stage.updatedAt) + (data.engineVersion===8&&stage.recoveryIntervalMs===60000?60000:900000) : 0;
    return retryAt > nowMs ? {kind:"interval", at:new Date(retryAt).toISOString()} : {kind:"queue"};
  }
  // Morning starts remain governed by the stage's own schedule and handoff.
  const windows = data.engineVersion===8?{ozon:[245,474],wildberries:[360,474],yandex_market:[410,474]}:{ozon:[245,354],wildberries:[360,404],yandex_market:[410,474]};
  const window = windows[group.id];
  const local = (now.getUTCHours()*60 + now.getUTCMinutes() + 420) % 1440;
  return window && (local < window[0] || local >= window[1]) ? {kind:"window"} : {kind:"schedule"};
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
