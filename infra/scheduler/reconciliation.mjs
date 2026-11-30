import {WINDOWS,HANDOFF_BUFFER_MINUTES,OZON_SCHEDULER_REQUEST_TIMEOUT_MS} from "./schedule.mjs";

const OZON_DAILY_SYNC_ROUTE = "/api/ozon/daily-sync";
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

// Cover the complete Ozon dispatch window plus the scheduler's HTTP request timeout.
// Round up to the next hour to tolerate scheduler and logging jitter.
export const LEGACY_OZON_EVIDENCE_WINDOW_MS = Math.ceil(
  ((WINDOWS.ozon.end - HANDOFF_BUFFER_MINUTES - WINDOWS.ozon.start) * MINUTE_MS + OZON_SCHEDULER_REQUEST_TIMEOUT_MS) / HOUR_MS
) * HOUR_MS;

export function parseSchedulerAttemptKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(value + ":00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 16) === value
    ? timestamp
    : null;
}

/**
 * Older Ozon handlers did not persist sync_terminal_receipt, attempt_key or
 * target_day. A single, unaggregated scheduler 429 can prove that the handler
 * returned, but it can never prove that the synchronization completed.
 * Any ambiguity deliberately leaves the attempt quarantined.
 */
export function classifyLegacyOzonRateLimit(rows, attemptKey, now = Date.now()) {
  const attemptAt = parseSchedulerAttemptKey(attemptKey);
  const nowAt = now instanceof Date ? now.getTime() : Number(now);
  if (attemptAt === null || !Number.isFinite(nowAt) || attemptAt > nowAt) return null;
  if (!Array.isArray(rows) || rows.length !== 1) return null;

  const row = rows[0];
  const details = row?.details;
  const createdAt = Date.parse(row?.created_at ?? "");
  if (!Number.isFinite(createdAt) || createdAt < attemptAt ||
      createdAt >= attemptAt + LEGACY_OZON_EVIDENCE_WINDOW_MS || createdAt > nowAt) return null;

  if (row.module !== "system" || row.object_id !== OZON_DAILY_SYNC_ROUTE ||
      row.action !== "system_error" || row.result !== "warning") return null;
  if (details?.route !== OZON_DAILY_SYNC_ROUTE || details.source !== "scheduler" ||
      details.method !== "GET" || details.category !== "RATE_LIMIT" ||
      Number(details.internal_http) !== 429 || Number(details.provider_http) !== 429 ||
      details.provider_path !== "/v1/analytics/stocks") return null;
  if (details.target_day != null || details.attempt_key != null) return null;

  const occurrences = Number(details.occurrences);
  if (!Number.isSafeInteger(occurrences) || occurrences !== 1) return null;
  if (Date.parse(details.first_seen) !== createdAt || Date.parse(details.last_seen) !== createdAt) return null;

  const retryAtValue = typeof details.retry_at === "string" ? Date.parse(details.retry_at) : NaN;
  return {
    state: "waiting",
    retryAt: Number.isFinite(retryAtValue) && retryAtValue > nowAt
      ? new Date(retryAtValue).toISOString()
      : null,
  };
}
