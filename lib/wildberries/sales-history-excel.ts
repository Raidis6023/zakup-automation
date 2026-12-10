import * as XLSX from "xlsx";
import { excelSaleDay } from "../marketplace-sales/excel";

const columns = [
  "Бренд",
  "День",
  "Артикул продавца",
  "Выкупили, шт.",
  "К перечислению за товар, руб.",
  "Заказано, шт.",
  "Сумма заказов минус комиссия WB, руб.",
];

function isQuantity(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) &&
    value >= -2_147_483_648 && value <= 2_147_483_647;
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e15;
}

export function parseWbSalesHistoryExcel(buffer: ArrayBuffer) {
  const workbook = XLSX.read(buffer, { type: "array", nodim: true, sheets: "report" });
  const sheet = workbook.Sheets.report;
  if (!sheet) throw new Error("В файле нет листа report.");

  const [header, ...body] = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 });
  const positions = columns.map(column => header?.indexOf(column) ?? -1);
  if (positions.some(index => index < 0)) throw new Error("В файле отсутствуют колонки отчёта WB.");

  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const keys = new Set<string>();
  const days = new Set<string>();
  const rows = body.flatMap((cells, index) => {
    if (!cells.some(cell => cell != null && cell !== "")) return [];
    const [brand, day, article, buyouts, payout, orders, ordersNet] = positions.map(position => cells[position]);
    const saleDay = excelSaleDay(day, date1904);
    const sellerArticle = typeof article === "string" || typeof article === "number"
      ? String(article).trim() : "";
    const errorPrefix = "Строка " + (index + 2);
    if (!saleDay || !sellerArticle || !isQuantity(buyouts) || !isQuantity(orders) ||
        orders < 0 || !isAmount(payout) || !isAmount(ordersNet)) {
      throw new Error(errorPrefix + " содержит неверную дату, артикул, количество или сумму.");
    }
    const key = saleDay + "|" + sellerArticle;
    if (keys.has(key)) throw new Error(errorPrefix + " повторяет сочетание даты и артикула.");
    keys.add(key);
    days.add(saleDay);
    return [{
      sale_day: saleDay,
      seller_article: sellerArticle,
      brand: typeof brand === "string" ? brand.trim() || null : null,
      buyout_units: buyouts,
      buyout_payout_rub: payout,
      order_units: orders,
      orders_net_commission_rub: ordersNet,
    }];
  });
  if (rows.length === 0) throw new Error("В отчёте нет строк с данными.");
  if (rows.length > 10_000) throw new Error("Сократите отчёт до 10 000 строк.");

  const sortedDays = [...days].sort();
  return {
    rows,
    dateFrom: sortedDays[0],
    dateTo: sortedDays[sortedDays.length - 1],
    days: days.size,
    buyouts: rows.reduce((total, row) => total + row.buyout_units, 0),
    orders: rows.reduce((total, row) => total + row.order_units, 0),
  };
}
