import { createAdminClient } from "@/lib/supabase/admin";
import type { Arrival, PlanProduct } from "./china-plan";

type SnapshotItem = {
  calculation_item_id: string;
  master_code?: string | null;
  offer_id: string;
  name: string | null;
  physical_stock: number;
  units_per_carton?: number | null;
  transport_carton_volume_m3?: number | null;
};

export class ChinaPlanningUnavailable extends Error {}

type Input = { weeks: number[]; arrivals: Arrival[]; canReduceRate?: boolean };

export function procurementDay() {
  const values = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Krasnoyarsk",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type: string) => values.find(part => part.type === type)?.value;
  return [get("year"), get("month"), get("day")].join("-");
}

export async function readChinaPlanProducts(runId: string, items: SnapshotItem[]): Promise<PlanProduct[]> {
  const { data, error } = await createAdminClient().rpc("get_china_transport_plan_inputs", { p_run_id: runId });
  if (error?.code === "PGRST202" || error?.code === "42883") throw new ChinaPlanningUnavailable();
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Нет подтверждённых данных для расчёта транспорта");
  }
  const inputs = data as Record<string, Input>;
  return items.filter(item => item.master_code).map(item => {
    const input = inputs[item.calculation_item_id];
    if (!input || input.weeks?.length !== 4 || !Array.isArray(input.arrivals)) {
      throw new Error("Не удалось сопоставить ЕНОТ со снимком продаж");
    }
    return {
      id: item.calculation_item_id, enot: item.master_code!, article: item.offer_id,
      name: item.name ?? item.offer_id, stock: Number(item.physical_stock),
      cartonUnits: Number(item.units_per_carton ?? 0), cartonM3: Number(item.transport_carton_volume_m3 ?? 0),
      weeks: input.weeks.map(Number), arrivals: input.arrivals, canReduceRate: input.canReduceRate,
    };
  });
}
