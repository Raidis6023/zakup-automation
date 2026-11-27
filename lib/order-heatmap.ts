export const markets = ["ozon", "wildberries", "yandex-market"] as const;
export type Market = (typeof markets)[number];
export const dayMs = 86_400_000;
export const maxDays = 30;

export function shiftDay(day: string, days: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + days * dayMs).toISOString().slice(0, 10);
}

export function localDay(time: number, offset: number) {
  return new Date(time + offset * 3_600_000).toISOString().slice(0, 10);
}

export function parseTimestamp(value: unknown, assumeMoscow = false) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return NaN;
  const time = value.trim().replace(" ", "T");
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(time)) return Date.parse(time);
  return assumeMoscow ? Date.parse(time + "+03:00") : NaN;
}

export function histogram(orders: Map<string, number>, start: number, end: number, offset: number) {
  const hours = Array<number>(24).fill(0);
  for (const time of orders.values()) {
    if (time >= start && time < end) {
      hours[new Date(time + offset * 3_600_000).getUTCHours()]++;
    }
  }
  return hours;
}
