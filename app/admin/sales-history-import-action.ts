"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseMarketplaceSalesExcel } from "@/lib/marketplace-sales/excel";
import { canImportSalesHistory } from "@/lib/marketplace-sales/import-access";
import { parseWbSalesHistoryExcel } from "@/lib/wildberries/sales-history-excel";

export async function importSalesHistory(_previous: { message: string; ok: boolean }, form: FormData) {
  if (!await canImportSalesHistory()) {
    return { ok: false, message: "Требуются права администратора." };
  }

  const file = form.get("file");
  const marketplace = form.get("marketplace");
  const scope = form.get("scope");
  const account = form.get("account");

  if (marketplace !== "wildberries" && marketplace !== "ozon" && marketplace !== "yandex_market") {
    return { ok: false, message: "Выберите маркетплейс." };
  }
  if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".xlsx") ||
      file.size === 0 || file.size > 900_000) {
    return { ok: false, message: "Выберите Excel-отчёт до 900 КБ." };
  }

  const db = createAdminClient();
  const importedAt = new Date().toISOString();
  const fileName = file.name;
  const buffer = await file.arrayBuffer();
  const date = (value: string) => value.split("-").reverse().join(".");
  const number = new Intl.NumberFormat("ru-RU");
  const reportSummary = (report: { rows: unknown[]; dateFrom: string; dateTo: string; days: number }) =>
    `Сохранено ${number.format(report.rows.length)} строк за ${date(report.dateFrom)}–${date(report.dateTo)}. Дней с данными — ${report.days}.`;

  try {
    if (marketplace === "wildberries") {
      if (typeof scope !== "string" || !["ip", "iris", "combined", "unspecified"].includes(scope)) {
        return { ok: false, message: "Укажите, к каким кабинетам WB относится отчёт." };
      }
      const report = parseWbSalesHistoryExcel(buffer);
      const { error } = await db.from("wb_sales_excel_daily").upsert(
        report.rows.map(row => ({ ...row, account_scope: scope, source_file: fileName, imported_at: importedAt })),
        { onConflict: "account_scope,sale_day,seller_article" },
      );
      if (error) {
        console.error("[SALES HISTORY EXCEL]", marketplace, error.code);
        return { ok: false, message: "Не удалось записать отчёт в базу. Повторите импорт." };
      }
      revalidatePath("/admin/scheduler/sales-history");
      return {
        ok: true,
        message: `${reportSummary(report)} Выкупили — ${number.format(report.buyouts)} шт. Заказали — ${number.format(report.orders)} шт.`,
      };
    }

    const accountName = typeof account === "string" ? account.trim().replace(/\s+/gu, " ") : "";
    if (!accountName || accountName.length > 100) {
      return { ok: false, message: "Укажите название кабинета до 100 символов." };
    }
    const report = parseMarketplaceSalesExcel(buffer);
    const { error } = await db.from("marketplace_sales_excel_daily").upsert(
      report.rows.map(row => ({
        ...row,
        marketplace,
        account_name: accountName,
        source_file: fileName,
        imported_at: importedAt,
      })),
      { onConflict: "marketplace,account_key,sale_day,seller_article" },
    );
    if (error) {
      console.error("[SALES HISTORY EXCEL]", marketplace, error.code);
      return { ok: false, message: "Не удалось записать отчёт в базу. Повторите импорт." };
    }
    revalidatePath("/admin/scheduler/sales-history");
    return { ok: true, message: `${reportSummary(report)} Продано — ${number.format(report.sold)} шт.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Не удалось прочитать отчёт." };
  }
}
