import { archivedCodes } from "../enot-archive";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Arrival, PlanProduct } from "./china-plan";

type SnapshotItem = {
  calculation_item_id: string;
  master_code?: string | null;
  offer_id: string;
  name: string | null;
  physical_stock: number;
};

export class ChinaPlanningUnavailable extends Error {}

type Input = { cartonUnits?:number; cartonVolume?:number; weeks: number[]; arrivals: Arrival[]; canReduceRate?: boolean; cartonKg: number | null; seasonal: boolean };

export function procurementDay() {
  const values = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Krasnoyarsk",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type: string) => values.find(part => part.type === type)?.value;
  return [get("year"), get("month"), get("day")].join("-");
}

export async function readChinaPlanProducts(runId: string|null, items: SnapshotItem[], available=false, live?:Record<string,Input>): Promise<PlanProduct[]> {
  const admin = createAdminClient();
  const { data, error } = live?{data:live,error:null}:await admin.rpc(available?"proc_available_plan_inputs":"get_china_transport_plan_inputs", { p_run_id: runId });
  if (error?.code === "PGRST202" || error?.code === "42883") throw new ChinaPlanningUnavailable();
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Нет подтверждённых данных для расчёта транспорта");
  }
  const inputs = data as Record<string, Input>;
  const archive = await archivedCodes(admin);
  const products = items.filter(item => item.master_code && !archive.has(item.master_code.trim()));
  const packaging = new Map<string, { units_per_carton: number | null; transport_carton_volume_m3: number | null }>();
  for (let offset = 0; !available && offset < products.length; offset += 100) {
    const ids = products.slice(offset, offset + 100).map(item => item.calculation_item_id);
    const { data: rows, error: snapshotError } = await admin.from("china_calculation_items")
      .select("id,units_per_carton,transport_carton_volume_m3").eq("calculation_run_id", runId).in("id", ids);
    if (snapshotError || rows?.length !== ids.length) {
      throw new Error("Не удалось прочитать данные транспортных коробов из снимка расчёта");
    }
    for (const row of rows) packaging.set(row.id, row);
  }
  const orderIds = [...new Set(Object.values(inputs).flatMap(input =>
    (input.arrivals ?? []).flatMap(arrival => arrival.orderId ? [arrival.orderId] : [])))];
  const orderNumbers = new Map<string, string | null>();
  const imported = new Set<string>();
  for (let offset = 0; offset < orderIds.length; offset += 100) {
    const { data: orders, error: orderError } = await admin.from("ved_orders")
      .select("id,order_number,draft_number,created_by_name,first_sent_to_ved_at").in("id", orderIds.slice(offset, offset + 100));
    if (orderError) {
      console.error("Could not read VED order numbers for procurement", orderError.message);
      break;
    }
    for (const order of orders ?? []) {
      orderNumbers.set(order.id, order.order_number || order.draft_number);
      if (order.created_by_name === "Импорт внешних заказов" && !order.first_sent_to_ved_at) imported.add(order.id);
    }
  }
  return products.flatMap<PlanProduct>(item => {
    const carton = packaging.get(item.calculation_item_id);
    const input = inputs[item.calculation_item_id];
    if (!input || input.weeks?.length !== 4 || !Array.isArray(input.arrivals) ||
        typeof input.seasonal !== "boolean" || !("cartonKg" in input)) {
      if(available)return [];
      throw new Error("Не удалось сопоставить ЕНОТ со снимком продаж");
    }
    return {
      id: item.calculation_item_id, enot: item.master_code!, article: item.offer_id,
      name: item.name ?? item.offer_id, stock: Number(item.physical_stock),
      cartonKg: Number(input.cartonKg ?? 0), seasonal: input.seasonal,
      cartonUnits: Number((available?input.cartonUnits:carton?.units_per_carton) ?? 0), cartonM3: Number((available?input.cartonVolume:carton?.transport_carton_volume_m3) ?? 0),
      weeks: input.weeks.map(Number), arrivals: input.arrivals.map(arrival => ({ ...arrival,
        imported: !!arrival.orderId && imported.has(arrival.orderId),
        orderNumber: arrival.orderId ? orderNumbers.get(arrival.orderId) : undefined,
      })), canReduceRate: input.canReduceRate,
    };
  });
}
