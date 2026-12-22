import { dailyChanges, type FinancePoint } from "../components/finance/finance-series";
import { prepareFinanceSeries } from "../components/finance/finance-series-cache";
import { shift, type Period } from "./report";

export async function dailyOzon({ from, to }: Period, signal: AbortSignal, revision: string) {
  const points: FinancePoint[] = [];
  for (let start = from; start <= to; start = shift(start, 7)) {
    signal.throwIfAborted();
    const end = shift(start, 6);
    const days = await prepareFinanceSeries("ozon", start, end < to ? end : to, "manager-" + revision);
    points.push(...dailyChanges(days, "ozon").map((point,i)=>{
      const report=days[i].report;
      const ad=report.advertising?.finance_total;
      const advertising=report.missing_days?.length || ad==null?null:Math.abs(ad);
      return {...point,v:{...point.v,advertising},composition:{...(point.composition??point.v),advertising}};
    }));
  }
  return points;
}
