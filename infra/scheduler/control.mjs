import { STAGES } from "./status.mjs";

export const CONTROL_PROTOCOL = 1;
export const CONTROL_ACTIONS = Object.freeze(["pause", "resume", "start_all"]);
const routes = new Set(STAGES.map(([, route]) => route));
const validId = value => typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
function validDay(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

export function initialControl() {
  return { version: CONTROL_PROTOCOL, paused: false, lastCommandId: null,
    lastCommandAction: null, lastCommandAppliedAt: null };
}

export function parseSavedControl(value) {
  if (!value || value.version !== CONTROL_PROTOCOL || typeof value.paused !== "boolean")
    throw new Error("Invalid scheduler control state");
  const empty = value.lastCommandId === null && value.lastCommandAction === null && value.lastCommandAppliedAt === null;
  const applied = validId(value.lastCommandId) && CONTROL_ACTIONS.includes(value.lastCommandAction) &&
    validTime(value.lastCommandAppliedAt) && value.paused === (value.lastCommandAction === "pause");
  if ((!empty && !applied) || (empty && value.paused)) throw new Error("Invalid scheduler control state");
  return { version: CONTROL_PROTOCOL, paused: value.paused, lastCommandId: value.lastCommandId,
    lastCommandAction: value.lastCommandAction, lastCommandAppliedAt: value.lastCommandAppliedAt };
}

export function parseControlReply(value) {
  if (!value || value.ok !== true || value.controlProtocol !== CONTROL_PROTOCOL ||
      !Array.isArray(value.requests) || value.requests.length > 100)
    throw new Error("Unsupported scheduler control protocol");
  if (value.control !== null && (!value.control || !validId(value.control.id) ||
      !CONTROL_ACTIONS.includes(value.control.action) || !validTime(value.control.requestedAt) ||
      typeof value.control.acknowledged !== "boolean")) throw new Error("Invalid scheduler command");
  const ids = new Set();
  for (const request of value.requests) {
    if (!request || !validId(request.id) || !routes.has(request.route) || !validDay(request.targetDay) || ids.has(request.id))
      throw new Error("Invalid scheduler execution request");
    ids.add(request.id);
  }
  return { control: value.control, requests: value.requests };
}

export function applyControlCommand(saved, command, now) {
  if (command === null) return saved;
  if (saved.lastCommandId !== null) {
    if (BigInt(command.id) < BigInt(saved.lastCommandId)) return saved;
    if (command.id === saved.lastCommandId) {
      if (command.action !== saved.lastCommandAction) throw new Error("Scheduler command changed after application");
      return saved;
    }
  }
  return { version: CONTROL_PROTOCOL, paused: command.action === "pause", lastCommandId: command.id,
    lastCommandAction: command.action, lastCommandAppliedAt: now.toISOString() };
}

export function controlSnapshot(saved, checkedAt, available) {
  return { protocol: CONTROL_PROTOCOL, paused: saved.paused, lastCommandId: saved.lastCommandId,
    lastCommandAction: saved.lastCommandAction, lastCommandAppliedAt: saved.lastCommandAppliedAt,
    checkedAt, available };
}
