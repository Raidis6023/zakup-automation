import { createElement } from "react";
import { displayNumber, exactNumber } from "@/lib/number-display";

export function formatSalesNumber(value: number | null | undefined, digits: 0 | 1 | 2 = 0) {
  const text = displayNumber(value, digits === 2 ? "dailySales" : digits === 1 ? "coverage" : "count");
  if (!digits || value == null) return text;
  return createElement("span", { title: exactNumber(value) }, text);
}
