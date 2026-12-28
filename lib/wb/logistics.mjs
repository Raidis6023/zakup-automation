// WB reports deliveryAmount in units. Only deliveryService reconciles
// to deliveryServiceSum, including signed adjustments and reverse logistics.
export function wbLogisticsRub(row) {
  const rubles = Number(row.deliveryService ?? 0);
  return Number.isFinite(rubles) ? rubles : 0;
}
