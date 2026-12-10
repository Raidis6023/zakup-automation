import * as XLSX from "xlsx";
import { excelSaleDay, parseMarketplaceSalesExcel, SALES_SHEET } from "./excel";

export const SALES_HISTORY_ACCOUNT = "ХоумУют";

type SaleRow = {
  sale_day: string;
  seller_article: string;
  sold_units: number;
  returned_units: number;
  cancelled_units: number;
};
type SheetRow = unknown[];

const ozonSheet = "По товарам";
const yandexSheet = "Транзакции по заказам и товарам";
const dayPattern = /\d{2}\.\d{2}\.\d{4}/g;
const deliveredStatus = "доставлен покупателю";
const confirmedReturn = /^возврат принят(?: на складе)?$/;
const otherReturn = /^возврат (?:оформлен|отправлен|в пути|утерян)$/;
const unredeemed = /^невыкуп (?:принят(?: на складе)?|отправлен|утерян)$/;

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function label(value: unknown): string {
  return text(value).toLowerCase().replace(/ё/g, "е").replace(/\s+/gu, " ");
}

function cells(sheet: XLSX.WorkSheet | undefined, name: string) {
  if (!sheet?.["!ref"]) throw new Error(`В отчёте нет листа «${name}» с данными.`);
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  if (range.e.r >= 50_000 || range.e.c >= 150) {
    throw new Error(`Лист «${name}» слишком большой. Экспортируйте отчёт за меньший период.`);
  }
  range.s = { r: 0, c: 0 };
  return XLSX.utils.sheet_to_json<SheetRow>(sheet, { header: 1, range });
}

function column(row: SheetRow, title: string) {
  const found = row.flatMap((cell, index) => label(cell) === label(title) ? [index] : []);
  if (found.length !== 1) throw new Error(`В отчёте ожидается один столбец «${title}».`);
  return found[0];
}

function integer(value: unknown, line: number) {
  const raw = text(value);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > 2_147_483_647) {
    throw new Error(`Строка ${line} содержит неверное количество товара.`);
  }
  return Number(raw);
}

function article(value: unknown, line: number) {
  const sku = text(value);
  if (!sku || sku === "–" || sku.length > 200) {
    throw new Error(`Строка ${line} содержит неверный артикул продавца.`);
  }
  return sku;
}

function addRow(rows: Map<string, SaleRow>, day: string, sku: string, sold: number, returned: number, cancelled: number) {
  const key = JSON.stringify([day, sku]);
  const existing = rows.get(key);
  if (existing) {
    existing.sold_units += sold;
    existing.returned_units += returned;
    existing.cancelled_units += cancelled;
  } else {
    rows.set(key, {
      sale_day: day, seller_article: sku, sold_units: sold, returned_units: returned, cancelled_units: cancelled,
    });
  }
}

function parseOzon(workbook: XLSX.WorkBook, date1904: boolean) {
  const rows = cells(workbook.Sheets[ozonSheet], ozonSheet);
  const sellerLine = rows.slice(0, 25).flat().find(value => /^продавец\s*:/iu.test(text(value)));
  if (sellerLine && label(text(sellerLine).split(":")[1]) !== label(SALES_HISTORY_ACCOUNT)) {
    throw new Error(`Выберите отчёт Ozon из кабинета «${SALES_HISTORY_ACCOUNT}».`);
  }
  const header = rows.findIndex(row => row.some(value => label(value) === "день") &&
    row.some(value => label(value) === "артикул"));
  if (header < 0 || !rows[header + 1]) throw new Error("В отчёте Ozon нет заголовков товаров по дням.");
  const dayColumn = column(rows[header], "День");
  const articleColumn = column(rows[header], "Артикул");
  const soldColumn = column(rows[header + 1], "Доставлено товаров");
  const returnedColumn = column(rows[header + 1], "Возвращено товаров (на дату заказа)");
  const cancelledColumn = column(rows[header + 1], "Отменено товаров (на дату заказа)");
  const result = new Map<string, SaleRow>();

  for (let index = header + 2; index < rows.length; index++) {
    const row = rows[index];
    const rawDay = text(row[dayColumn]);
    if (label(row[0]) === "итого и среднее" || (!rawDay && !text(row[articleColumn]))) continue;
    const day = excelSaleDay(row[dayColumn], date1904);
    if (!day) throw new Error(`Строка ${index + 1} содержит неверную дату Ozon.`);
    const line = index + 1;
    addRow(result, day, article(row[articleColumn], line),
      integer(row[soldColumn], line), integer(row[returnedColumn], line), integer(row[cancelledColumn], line));
  }
  return result;
}

function parseYandex(workbook: XLSX.WorkBook, date1904: boolean) {
  const summary = cells(workbook.Sheets["Сводка"], "Сводка");
  const caption = summary.slice(0, 15).flat().find(value => /^отчет о заказах за период/i.test(label(value)));
  const [from, to] = (text(caption).match(dayPattern) ?? []).map(value => excelSaleDay(value, date1904));
  if (!from || !to || from > to) throw new Error("В отчёте Яндекс Маркета не указан корректный период.");
  const stores = summary.slice(0, 15).flat().find(value => /^названия магазинов\s*:/iu.test(text(value)));
  if (stores && text(stores).slice(text(stores).indexOf(":") + 1).split(",")
    .some(name => !label(name).startsWith(label(SALES_HISTORY_ACCOUNT)))) {
    throw new Error(`Выберите отчёт Яндекс Маркета из кабинета «${SALES_HISTORY_ACCOUNT}».`);
  }
  const rows = cells(workbook.Sheets[yandexSheet], yandexSheet);
  const header = rows.findIndex(row => row.some(value => label(value) === "дата оформления") &&
    row.some(value => label(value) === "статус товара"));
  if (header < 0) throw new Error("В отчёте Яндекс Маркета нет заголовков транзакций.");
  const dayColumn = column(rows[header], "Дата оформления");
  const skuColumn = column(rows[header], "Ваш SKU");
  const statusColumn = column(rows[header], "Статус товара");
  const unitsColumn = column(rows[header], "Доставлено или возвращено");
  const deliveryColumn = column(rows[header], "Дата доставки заказа");
  const orderColumn = column(rows[header], "Номер заказа");
  const storeColumn = column(rows[header], "ID магазинов");
  const modifiedColumn = column(rows[header], "Статус изменен");
  const result = new Map<string, SaleRow>();
  const transactions = new Set<string>();

  for (let index = header + 1; index < rows.length; index++) {
    const row = rows[index];
    const order = text(row[orderColumn]);
    if (!order) continue;
    const line = index + 1;
    const day = excelSaleDay(row[dayColumn], date1904);
    if (!day) throw new Error(`Строка ${line} содержит неверную дату оформления заказа.`);
    if (day < from || day > to) continue;
    const sku = article(row[skuColumn], line);
    const status = label(row[statusColumn]);
    const units = integer(row[unitsColumn], line);
    const key = JSON.stringify([text(row[storeColumn]), order, sku, status, text(row[modifiedColumn]), units]);
    if (transactions.has(key)) continue;
    transactions.add(key);

    if (status === deliveredStatus) addRow(result, day, sku, units, 0, 0);
    else if (confirmedReturn.test(status)) addRow(result, day, sku, units, units, 0);
    else if (otherReturn.test(status) && excelSaleDay(row[deliveryColumn], date1904)) {
      addRow(result, day, sku, units, 0, 0);
    } else if (status === "отменен") addRow(result, day, sku, 0, 0, units);
    else if (unredeemed.test(status)) addRow(result, day, sku, 0, 0, 0);
    else throw new Error(`Строка ${line} содержит неподдерживаемый статус товара.`);
  }
  return result;
}

export function parseNativeMarketplaceSalesExcel(buffer: ArrayBuffer, marketplace: "ozon" | "yandex_market") {
  const workbook = XLSX.read(buffer, {
    type: "array", nodim: true,
    sheets: marketplace === "ozon" ? [ozonSheet, SALES_SHEET] : ["Сводка", yandexSheet, SALES_SHEET],
  });
  const expectedSheet = marketplace === "ozon" ? ozonSheet : yandexSheet;
  if (!workbook.Sheets[expectedSheet] && workbook.Sheets[SALES_SHEET]) {
    return parseMarketplaceSalesExcel(buffer);
  }
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const result = marketplace === "ozon" ? parseOzon(workbook, date1904) : parseYandex(workbook, date1904);
  const rows = [...result.values()];
  if (!rows.length) throw new Error("В отчёте нет товаров за указанный период.");
  const days = [...new Set(rows.map(row => row.sale_day))].sort();
  return {
    rows, dateFrom: days[0], dateTo: days[days.length - 1], days: days.length,
    sold: rows.reduce((total, row) => total + row.sold_units, 0),
  };
}
