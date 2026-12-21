import { displayNumber } from "@/lib/number-display";

export function formatSalesNumber(value: number | null | undefined, digits: 0 | 1 | 2 = 0) {
  return displayNumber(value, digits === 2 ? "dailySales" : digits === 1 ? "coverage" : "count");
}
