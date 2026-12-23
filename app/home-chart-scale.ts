type Unit = "₽" | "шт.";

const compact = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 2 });
const precise = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

// Each unit gets one shared range across the visible series for this period.
export function homeChartScale(values: (number | null)[], unit: Unit) {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  if (!valid.length) return null;

  // Work in kopecks or whole items so the middle tick stays representable.
  const factor = unit === "₽" ? 100 : 1;
  const low = Math.round(Math.min(...valid) * factor);
  const high = Math.round(Math.max(...valid) * factor);
  const spread = high - low;
  const step = Math.max(1, 10 ** Math.floor(Math.log10(Math.max(1, spread / 20))));
  const pad = spread ? Math.round(spread * 0.05) : Math.max(factor, Math.round(Math.abs(high) * 0.05));
  let bottom = Math.floor((low - pad) / step) * step;
  let top = Math.ceil((high + pad) / step) * step;
  if (low >= 0) bottom = Math.max(0, bottom);
  if (high < 0) top = Math.min(0, top);

  if (top - bottom > 1 && (top - bottom) % 2) {
    if (high < 0) bottom--;
    else top++;
  }
  const ticks = top - bottom === 1 ? [top, bottom] : [top, (top + bottom) / 2, bottom];
  const numbers = ticks.map(t => t / factor);
  const labels = numbers.map(v => compact.format(v));
  // Narrow ranges at high values can otherwise have identical compact labels.
  const distinct = new Set(labels).size === labels.length ? labels : numbers.map(v => precise.format(v));
  const y = (value: number) => (top - value * factor) / (top - bottom) * 100;
  return {
    labels: distinct.map(label => label + " " + unit),
    zero: low < 0 && high > 0 ? y(0) / 100 : undefined,
    unit,
    y,
  };
}
