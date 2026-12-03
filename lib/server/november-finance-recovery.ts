import "server-only";

export const recoveryStart = "2026-11-01";
export const recoveryEnd = "2026-12-02";
export const financeDayMs = 86_400_000;

export function financeDayShift(day: string, offset: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + offset * financeDayMs).toISOString().slice(0, 10);
}

export function financeDays(from: string, to: string) {
  const count = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / financeDayMs) + 1);
  return Array.from({ length: count }, (_, i) => financeDayShift(from, i));
}

export function earlierRecoveryEnd(rollingFrom: string) {
  return [financeDayShift(rollingFrom, -1), recoveryEnd].sort()[0];
}
