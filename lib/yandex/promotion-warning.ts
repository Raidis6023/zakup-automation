import type { MetricTotals } from '../ozon/campaign-metrics';

type OfferLocation = { offer_id: string; row: number };
type MissingMetrics = MetricTotals<null> & { offer_id: string };
type WarningSummary = {
  code: 'MISSING_EXPENSE';
  missing_rows: number;
  missing_offers: number;
  offers: OfferLocation[];
  recheck?: { id: string | null; at: string; next: string; state: string };
};

const WARNING_MARKER = 'PANDA_YM_SHOWS_WARNING_';
const PREFIX = WARNING_MARKER + 'V1:';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validLocation(value: unknown): value is OfferLocation {
  return record(value) && typeof value.offer_id === 'string' && !!value.offer_id && positiveInteger(value.row);
}

function validSummary(value: unknown): value is WarningSummary {
  return record(value) && value.code === 'MISSING_EXPENSE' &&
    positiveInteger(value.missing_rows) && positiveInteger(value.missing_offers) &&
    value.missing_offers <= value.missing_rows && Array.isArray(value.offers) &&
    value.offers.length === value.missing_rows && value.offers.every(validLocation);
}

function validMetrics(value: unknown): value is MissingMetrics {
  if (!record(value) || typeof value.offer_id !== 'string' || !value.offer_id || value.expense !== null) return false;
  return ['views', 'clicks', 'carts', 'orders', 'revenue'].every(field => {
    const n = value[field];
    return n === null || (typeof n === 'number' && Number.isFinite(n) && n >= 0 &&
      (field === 'revenue' || Number.isInteger(n)));
  });
}

function metricsForSummary(summary: WarningSummary, metrics: unknown): metrics is MissingMetrics[] {
  if (!Array.isArray(metrics) || metrics.length !== summary.missing_offers || !metrics.every(validMetrics)) return false;
  const ids = new Set(metrics.map(row => row.offer_id));
  return ids.size === summary.missing_offers && summary.offers.every(offer => ids.has(offer.offer_id)) &&
    new Set(summary.offers.map(offer => offer.offer_id)).size === ids.size;
}

// Original installations require a numeric daily expense. Keep only the
// aggregated rows with unknown spend in the terminal job on these installations.
export function encodePromotionWarning(summary: WarningSummary, metrics: MissingMetrics[]): string {
  if (!metricsForSummary(summary, metrics)) throw new Error('Некорректные метрики рекламного отчёта ЯМ');
  return PREFIX + JSON.stringify({ ...summary, metrics });
}

export function readPromotionWarning(job: { status?: unknown; kind?: unknown; error?: unknown; warning?: unknown }):
  (WarningSummary & { metrics: MissingMetrics[] }) | null {
  if (job.status !== 'complete' || job.kind !== 'shows') return null;
  if (typeof job.error === 'string' && job.error.startsWith(WARNING_MARKER)) {
    if (!job.error.startsWith(PREFIX)) throw new Error('Неизвестная версия сохранённых метрик рекламного отчёта ЯМ');
    let saved: unknown;
    try {
      saved = JSON.parse(job.error.slice(PREFIX.length));
    } catch {
      throw new Error('Повреждены сохранённые метрики рекламного отчёта ЯМ');
    }
    const metrics = record(saved) ? saved.metrics : undefined;
    if (!validSummary(saved) || !metricsForSummary(saved, metrics)) {
      throw new Error('Повреждены сохранённые метрики рекламного отчёта ЯМ');
    }
    return { ...saved, metrics };
  }
  if (job.warning == null) return null;
  if (!validSummary(job.warning)) throw new Error('Повреждено предупреждение рекламного отчёта ЯМ');
  return { ...job.warning, metrics: [] };
}
