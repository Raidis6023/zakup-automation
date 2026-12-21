/** Display only. Never parse the result back into a calculation or an export. */
export const precision = {
  count: 0, amount: 0, profitability: 0, days: 0,
  price: 1, purchasePrice: 1, margin: 1, roi: 1, percent: 1, change: 1,
  coverage: 1, dimension: 1, rating: 1, load: 1,
  exchangeRate: 2, unitCost: 2, unitExpense: 2, clickCost: 2,
  conversion: 2, dailySales: 2, coefficient: 2, shipmentVolume: 2,
  weight: 3, cartonVolume: 4, unitVolume: 6,
} as const;

type Metric = keyof typeof precision;
type Options = {
  /** Cards may omit trailing zeros. Tables and exchange rates keep them. */
  card?: boolean;
  /** Convert a fraction to percentage points once, using decimal formatting. */
  ratio?: boolean;
  signed?: boolean;
};

const formats = new Map<string, Intl.NumberFormat>();
const space = "\u00a0";

export function displayNumber(
  value: number | null | undefined,
  metric: Metric | number,
  unit = "",
  { card = false, ratio = false, signed = false }: Options = {},
): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const digits = typeof metric === "number" ? metric : precision[metric];
  const min = card && metric !== "exchangeRate" ? 0 : digits;
  const key = digits + "/" + min + "/" + ratio;
  let formatter = formats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("ru-RU", {
      style: ratio ? "percent" : "decimal",
      minimumFractionDigits: min, maximumFractionDigits: digits,
      useGrouping: true,
    });
    formats.set(key, formatter);
  }
  const suffix = unit ? space + unit : "";
  const absolute = formatter.format(Math.abs(value)).split("%")[0].trimEnd();
  if (value !== 0 && /^0(?:,0+)?$/.test(absolute)) {
    const step = digits ? "0," + "0".repeat(digits - 1) + "1" : "1";
    return (value < 0 ? ">−" : "<") + step + suffix;
  }
  return (value < 0 ? "−" : signed && value > 0 ? "+" : "") + absolute + suffix;
}

const exact = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 20 });
export function exactNumber(value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  if (value !== 0 && Math.abs(value) < 1e-20) return String(value).replace(".", ",");
  return exact.format(value || 0).replace("-", "−");
}

// Show the actual surplus without introducing binary subtraction noise (68.004 - 68).
export function exactSurplus(actual: number, limit: number) {
  const decimals = (n: number) => {
    const [mantissa, exponent] = String(n).split("e");
    return (mantissa.split(".")[1]?.length ?? 0) - Number(exponent || 0);
  };
  const places = Math.max(0, decimals(actual), decimals(limit));
  return exactNumber(Number((actual - limit).toFixed(Math.min(places, 100))));
}
