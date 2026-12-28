import { createAdminClient } from "@/lib/supabase/admin";
import { readFinance, type FbyDemandEntry } from "@/lib/yandex/finance-cache";
import { procurementDay } from "./china-data";

// Only completed, published FBY days are eligible. No network calls to the
// marketplace. Use exactly the finance projection, including its refund rules.
export async function refreshFbyDemand() {
  const db = createAdminClient();
  const today = Date.parse(procurementDay());
  const date = (ago: number) => new Date(today - ago * 86400000).toISOString().slice(0, 10);
  const period = {p_start: date(28), p_end: date(1)};
  const {data: state, error} = await db.rpc("proc_fby_state", period);
  if (error) throw error;
  if (!state?.revision) return false;
  if (state.ready) return true;
  const entries: FbyDemandEntry[] = [];
  const finance = await readFinance(period.p_start, period.p_end, "fbo", "service", false,
    row => entries.push(row));
  if (!finance || finance.scheme !== "fbo" || finance.daily.length !== 28) return false;
  const sums = new Map<string, number>();
  for (const row of entries) {
    const key = JSON.stringify([row.enot, row.article]);
    sums.set(key, (sums.get(key) ?? 0) + row.units);
  }
  for (const row of finance.rows) {
    if (!row.master_code) continue;
    const key = JSON.stringify([row.master_code, row.article]);
    if ((sums.get(key) ?? 0) !== row.buyouts) throw Error("Дневные выкупы ЯМ расходятся с итогом");
    sums.delete(key);
  }
  if (sums.size) throw Error("Лишние позиции в дневных выкупах ЯМ");
  const saved = await db.rpc("proc_store_fby", {
    ...period, p_revision: state.revision, p_entries: entries,
  });
  if (saved.error) throw saved.error;
  return saved.data === true;
}
