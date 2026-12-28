import { dateAt, vehicles } from "./china-plan";

type Order = {
  order_number: string | null;
  created_by_name: string | null;
  ved_forecast_date?:string|null;
  china_plan_vehicle?:string|null;
  first_sent_to_ved_at: string | null;
  expected_arrival_date: string | null;
  actual_arrival_date: string | null;
  calculation_scenario: string | null;
  transport_mode: string | null;
};

export function isFebruaryImport(number?: string | null, day?: string | null) {
  return !!number && day?.slice(0, 10) === "2027-02-28";
}

export const februaryEstimate = "Февраль 2027 · ориентировочно";

// Keep the same transport and first-handoff precedence as both SQL plans.
export function deliveryPlan(order: Order) {
  const container = order.china_plan_vehicle ? order.china_plan_vehicle==="container" : order.transport_mode === "container" || order.calculation_scenario === "container";
  const days = container ? vehicles[0].days : vehicles[1].days;
  const imported = order.created_by_name === "Импорт внешних заказов";
  let day = order.expected_arrival_date?.slice(0, 10);
  if (order.first_sent_to_ved_at) {
    const sent = new Date(order.first_sent_to_ved_at);
    if (Number.isFinite(sent.getTime())) {
      day = dateAt(sent.toLocaleDateString("sv-SE", { timeZone: "Asia/Krasnoyarsk" }), days);
    }
  }
  const buffered = order.first_sent_to_ved_at ? day : null;
  if(order.ved_forecast_date) day=order.ved_forecast_date;
  const monthOnly = !order.ved_forecast_date && imported && !order.first_sent_to_ved_at && isFebruaryImport(order.order_number, day);
  const label = !day || order.actual_arrival_date ? null :
    monthOnly ? februaryEstimate : day.split("-").reverse().join(".");
  return { container, days, label, imported, day, buffered, plan:buffered?dateAt(buffered,-10):null };
}
