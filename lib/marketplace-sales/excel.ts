import * as XLSX from "xlsx";

export const SALES_SHEET = "Продажи";
export const SALES_HEADERS = [
  "Дата",
  "Артикул продавца",
  "Продано, шт.",
  "Возвращено, шт.",
  "Отменено, шт.",
] as const;

export function excelSaleDay(value: unknown, date1904: boolean) {
  let iso = "";
  if (typeof value === "number" && Number.isInteger(value)) {
    const date = XLSX.SSF.parse_date_code(value, { date1904 });
    if (date) {
      iso = [date.y, date.m, date.d].map((part, index) =>
        String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
    }
  } else if (typeof value === "string") {
    const input = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(input)) iso = input;
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(input)) iso = input.split(".").reverse().join("-");
  }
  if (!iso || iso.slice(0, 4) === "0000") return null;
  const timestamp = Date.parse(iso + "T00:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === iso
    ? iso : null;
}

function quantity(value: unknown): number | undefined {
  const input = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof input === "number" && Number.isInteger(input) && input >= 0 && input <= 2_147_483_647
    ? input : undefined;
}

function optionalQuantity(value: unknown) {
  return value == null || value === "" ? null : quantity(value);
}

export function parseMarketplaceSalesExcel(buffer: ArrayBuffer) {
  const workbook = XLSX.read(buffer, { type: "array", nodim: true, sheets: SALES_SHEET });
  const sheet = workbook.Sheets[SALES_SHEET];
  if (!sheet) throw new Error("В файле нет листа «Продажи». Воспользуйтесь шаблоном.");

  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1");
  if (range.e.r > 10_000 || range.e.c > 100) {
    throw new Error("Сократите отчёт до 10 000 строк и оставьте только нужные колонки.");
  }
  range.s = { r: 0, c: 0 };
  const [header, ...body] = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, range });
  const indexes = SALES_HEADERS.map(column => header?.findIndex(cell =>
    typeof cell === "string" && cell.trim() === column) ?? -1);
  if (indexes.slice(0, 3).some(index => index < 0)) {
    throw new Error("Нужны колонки «Дата», «Артикул продавца» и «Продано, шт.».");
  }

  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const keys = new Set<string>();
  const days = new Set<string>();
  const rows = body.flatMap((cells, index) => {
    if (!cells.some(cell => cell != null && cell !== "")) return [];
    const [day, , sold, returned, cancelled] = indexes.map(position => cells[position]);
    const articleCell = sheet[XLSX.utils.encode_cell({ r: index + 1, c: indexes[1] })];
    const article = articleCell && (typeof articleCell.v === "string" || typeof articleCell.v === "number")
      ? String(articleCell.w ?? articleCell.v).trim() : "";
    const saleDay = excelSaleDay(day, date1904);
    const soldUnits = quantity(sold);
    const returnedUnits = optionalQuantity(returned);
    const cancelledUnits = optionalQuantity(cancelled);
    const errorPrefix = "Строка " + (index + 2);
    if (!saleDay || !article || article.length > 200 ||
        soldUnits === undefined || returnedUnits === undefined || cancelledUnits === undefined) {
      throw new Error(errorPrefix + " содержит неверную дату, артикул или количество.");
    }
    const key = saleDay + "|" + article;
    if (keys.has(key)) throw new Error(errorPrefix + " повторяет сочетание даты и артикула.");
    keys.add(key);
    days.add(saleDay);
    return [{
      sale_day: saleDay,
      seller_article: article,
      sold_units: soldUnits,
      returned_units: returnedUnits,
      cancelled_units: cancelledUnits,
    }];
  });
  if (!rows.length) throw new Error("В отчёте нет строк с данными.");

  const sortedDays = [...days].sort();
  return {
    rows,
    dateFrom: sortedDays[0],
    dateTo: sortedDays[sortedDays.length - 1],
    days: days.size,
    sold: rows.reduce((total, row) => total + row.sold_units, 0),
  };
}
