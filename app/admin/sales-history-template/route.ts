import * as XLSX from "xlsx";
import { SALES_HEADERS, SALES_SHEET } from "@/lib/marketplace-sales/excel";
import { canImportSalesHistory } from "@/lib/marketplace-sales/import-access";

export async function GET() {
  if (!await canImportSalesHistory()) {
    return new Response("Требуются права администратора.", { status: 403 });
  }

  const sales = XLSX.utils.aoa_to_sheet([[...SALES_HEADERS]]);
  sales["!cols"] = [{ wch: 16 }, { wch: 32 }, { wch: 17 }, { wch: 19 }, { wch: 17 }];
  const guide = XLSX.utils.aoa_to_sheet([
    ["Как заполнить шаблон"],
    ["Для каждого кабинета подготовьте отдельный файл."],
    ["На листе «Продажи» указывайте одну строку на дату и артикул продавца."],
    ["Дата — ДД.ММ.ГГГГ или стандартная дата Excel."],
    ["Артикул с ведущими нулями вводите как текст."],
    ["Укажите продажи в штуках до вычета возвратов."],
    ["Возвраты и отмены можно оставить пустыми, если этих данных нет."],
  ]);
  guide["!cols"] = [{ wch: 82 }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sales, SALES_SHEET);
  XLSX.utils.book_append_sheet(workbook, guide, "Инструкция");
  const file: ArrayBuffer = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
  return new Response(file, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="panda-sales-history.xlsx"',
      "Cache-Control": "private, no-store",
    },
  });
}
