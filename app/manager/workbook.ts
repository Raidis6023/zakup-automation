import ExcelJS from "exceljs";
import { identity, labels, markets, products, ratio, sum, total, profitCoverage, type Figures, type MarketReport, type Period } from "./report";

type Value = string | number | null | undefined;
const rub = '#,##0;[Red](#,##0);0';
const unit = '#,##0.00;[Red](#,##0.00);0.00';
const price = '#,##0.0;[Red](#,##0.0);0.0';
const pct = '0.0%;[Red](0.0%);0.0%';
const profitability = '0%;[Red](0%);0%';
const qty = '#,##0;[Red](#,##0);0';
const colors = {
  regular: "FFFFFF", amount: "D8E4BC", ads: "B8CCE4", storage: "F2DCDB",
  units: "CCC0DA", cost: "C3D69B", stock: "DCE6F1", summary: "EAF1DE",
};
type Tone = keyof typeof colors;
type Column = [string, Tone, string?, number?];
const finance: Column[] = [
  ["Прибыль от продаж, ₽", "regular", rub], ["Выручка, ₽", "amount", rub],
  ["Реклама, ₽", "ads", rub], ["ДРР", "ads", pct], ["Хранение, ₽", "storage", rub],
  ["Расч. выкупы, шт.", "units", qty],
];
const figures = (r: Figures) => [r.profit, r.revenue, r.advertising, ratio(r.advertising, r.revenue), r.storage, r.buyouts];

function paint(cell: ExcelJS.Cell, tone: Tone, strong = false, format?: string) {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + colors[tone] } };
  cell.font = { name: "Calibri", size: 11, bold: strong, color: { argb: "FF1C283A" } };
  cell.border = { bottom: { style: "thin", color: { argb: "FFBCC6CF" } } };
  if (format) cell.numFmt = format;
}

function table(sheet: ExcelJS.Worksheet, columns: Column[], rows: Value[][], frozen: number) {
  sheet.views = [{ state: "frozen", xSplit: frozen, ySplit: 1 }];
  sheet.columns = columns.map(([header,,, width]) => ({ header, width: width ?? 18 }));
  sheet.getRow(1).height = 46;
  sheet.addRows(rows);
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + rows.length, column: columns.length } };
  sheet.eachRow((row, i) => {
    columns.forEach(([, tone, format], j) => {
      const cell = row.getCell(j + 1);
      paint(cell, i === 1 && tone === "regular" ? "summary" : tone, i === 1, i === 1 ? undefined : format);
      if (i === 1) cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    });
  });
}

function extraColumn(name: string): Column {
  const tone = /хранен/i.test(name) ? "storage" : /реклам|логистик/i.test(name) ? "ads"
    : /в пути|остатк/i.test(name) ? "stock" : /шт\./.test(name) ? "units" : "cost";
  return [name, tone, name.endsWith("₽") ? rub : undefined, Math.min(45, Math.max(18, name.length / 2))];
}

export function buildWorkbook(input: MarketReport[], period: Period, catalog: Record<string, string>) {
  const reports = markets.flatMap(m => input.filter(r => r.market === m));
  if (!reports.length) throw Error("Не выбраны площадки");
  const book = new ExcelJS.Workbook();
  const summary = book.addWorksheet("Сводка");
  const rows = products(reports, catalog);
  const index = new Map(rows.map(r => [r.id, r]));
  const all = total(reports.map(r => r.totals));
  const groups = [...reports, {
    market: null, totals: all, items: reports.flatMap(r => r.items),
    adjustment: sum(reports.map(r => r.adjustment)), warnings: reports.flatMap(r => r.warnings),
  }].map(g => ({ ...g, direct: total(g.items) }));
  type Group = (typeof groups)[number];
  const line = (label: string, read: (g: Group) => Value, tone: Tone, format?: string, strong = false) => {
    const row = summary.addRow([label, ...groups.map(read)]);
    for (let i = 1; i <= groups.length + 1; i++) {
      paint(row.getCell(i), i === 1 && !strong ? "regular" : tone, strong || i === groups.length + 1, i > 1 ? format : undefined);
    }
    return row;
  };
  summary.views = [{ state: "frozen", xSplit: 1, ySplit: 3 }];
  summary.getColumn(1).width = 42;
  groups.forEach((_, i) => { summary.getColumn(i + 2).width = 26; });
  line("Финансовый результат • ПАНДА", g => g.market ? labels[g.market] : "Итого", "amount", undefined, true);
  line("Период", () => period.from.split("-").reverse().join(".") + " – " + period.to.split("-").reverse().join("."), "regular");
  line("По всем начислениям", () => "", "summary", undefined, true);
  line("Выручка, ₽", g => g.totals.revenue, "amount", rub);
  line("Прибыль от продаж, ₽", g => g.totals.profit, "regular", rub, true);
  line("Рентабельность", g => ratio(g.totals.profit, g.totals.revenue), "regular", profitability);
  line("Заказы, шт.", g => g.totals.orders, "units", qty);
  line("Расчётные выкупы, шт.", g => g.totals.buyouts, "units", qty);
  line("Реклама по начислениям, ₽", g => g.totals.advertising, "ads", rub);
  line("ДРР", g => ratio(g.totals.advertising, g.totals.revenue), "ads", pct);
  line("Хранение, ₽", g => g.totals.storage, "storage", rub);
  line("Результаты по товарам", () => "", "summary", undefined, true);
  line("Прибыль по товарам, ₽", g => g.direct.profit, "regular", rub);
  line("Нераспределённые начисления, ₽", g => g.adjustment, "cost", rub);
  line("Реклама по товарам, ₽", g => g.direct.advertising, "ads", rub);
  line("Себестоимость, ₽", g => sum(g.items.map(r => r.cost)), "cost", rub);
  line("ТК Маяк, ₽", g => sum(g.items.map(r => r.mayak)), "cost", rub);
  line("Артикулы без ЕНОТа", g => g.items.filter(r => !r.code).length, "regular", qty);
  line("Артикулы без расчёта прибыли", g => g.items.filter(r => r.profit == null).length, "regular", qty);
  line("Прибыль по рассчитанным дням и товарам с корректировками, ₽ (предв.)",g=>profitCoverage(g.market?reports.filter(r=>r.market===g.market):reports).partial,"regular",rub);
  line("Источник рекламы",g=>g.market?reports.find(r=>r.market===g.market)?.adBasis:"Начисления","summary");
  line("Кампании, справочно (не вычитать), ₽",g=>g.market?reports.find(r=>r.market===g.market)?.campaignSpend:null,"ads",rub);
  const status = line("Полнота данных", g => g.warnings.length ? g.market ? g.warnings.join(" ") : "Предварительно" : "Без предупреждений", "summary");
  status.height = Math.min(400, 25 + 15 * Math.ceil(Math.max(...reports.map(r => r.warnings.join(" ").length)) / 21));
  status.alignment = { vertical: "middle", wrapText: true };

  for (const report of reports) {
    const extra = [...new Set(report.items.flatMap(i => Object.keys(i.details)))];
    const columns: Column[] = [
      ["ЕНОТ", "regular"], ["Артикул", "regular", undefined, 26], ["КМ", "regular"], ["Товар", "regular", undefined, 52],
      ["% от оборота", "units", pct], ...finance,
      ["Заказы, шт.", "units", qty], ["Отмены, шт.", "units", qty],
      ["Себестоимость, ₽", "cost", rub], ["Цена закупа, ₽/шт.", "cost", price],
      ["ТК Маяк, ₽", "cost", rub], ["ТК Маяк, ₽/шт.", "cost", unit],
      ["Рентабельность", "regular", profitability], ["ROAS", "stock", "0.00"], ["Прибыль, ₽/шт.", "regular", unit],
      ["ABC по ЕНОТу", "regular"], ["Недостающие данные", "regular", undefined, 42],
      ...extra.map(extraColumn),
      ...(report.market==="yandex"?[["Прибыль за рассчитанные дни (предв.), ₽","regular",unit] as Column]:[]),
    ];
    table(book.addWorksheet(labels[report.market]), columns, report.items.map(item => [
      item.code, item.article, item.manager, item.name, ratio(item.revenue, report.totals.revenue),
      ...figures(item), item.orders, item.cancellations, item.cost, item.costUnit, item.mayak, item.mayakUnit,
      ratio(item.profit, item.revenue), ratio(item.profit, item.advertising), ratio(item.profit, item.buyouts),
      index.get(identity(item))?.ranks[report.market], item.gaps.join(", "), ...extra.map(k => item.details[k]), ...(report.market==="yandex"?[item.dailyProfit??null]:[]),
    ]), 2);
  }
  const managerColumns: Column[] = reports.map(r => ["КМ " + labels[r.market], "regular"]);
  const abcColumns: Column[] = reports.map(r => ["ABC " + labels[r.market], "regular"]);
  table(book.addWorksheet("Товары"), [
    ["ЕНОТ", "regular"], ...managerColumns, ["Название товара из Озона", "regular", undefined, 52],
    ...finance, ...abcColumns, ["Артикулы", "regular", undefined, 42],
  ], rows.map(r => [r.code, ...reports.map(m => r.managers[m.market]), r.name, ...figures(r),
    ...reports.map(m => r.ranks[m.market]), r.articles.join(", ")]), 1);
  const gaps=reports.flatMap(r=>r.deliveryGaps??[]);
  if(gaps.length)table(book.addWorksheet("ЯМ · сверка доставок"),[
    ["Дата заказа","regular",undefined,18],["Номер заказа","regular",undefined,22],["Артикул","regular",undefined,28],
    ["Причина","regular",undefined,40],["Статус в отчёте Яндекса","regular",undefined,40],
  ],gaps.map(g=>[g.day,g.orderId,g.article,g.reason,g.status]),2);
  return book;
}

export async function saveReport(reports: MarketReport[], period: Period, catalog: Record<string, string>) {
  const buffer = await buildWorkbook(reports, period, catalog).xlsx.writeBuffer();
  const href = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = "ПАНДА — " + reports.map(r => labels[r.market]).join(" + ") + " — " + period.from + " — " + period.to + ".xlsx";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}
