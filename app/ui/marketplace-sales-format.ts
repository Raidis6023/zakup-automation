const numberFormats = [
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }),
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }),
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }),
] as const;

export function formatSalesNumber(value: number | null | undefined, digits: 0 | 1 | 2 = 0) {
  return value == null || !Number.isFinite(value) ? "—" : numberFormats[digits].format(value);
}
