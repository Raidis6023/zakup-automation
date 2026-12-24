import { redirect } from "next/navigation";
import PageHeader from "@/app/ui/PageHeader";
import { canImportSalesHistory } from "@/lib/marketplace-sales/import-access";
import { summarizeCoverage, type Coverage } from "@/lib/marketplace-sales/coverage";
import { createAdminClient } from "@/lib/supabase/admin";
import PromotionImport from "./PromotionImport";
import SalesHistoryImport from "./SalesHistoryImport";
import styles from "./sales-history.module.css";

export const dynamic = "force-dynamic";

function date(day: string) {
  return day.split("-").reverse().join(".");
}

function DateRanges({ ranges }: { ranges: { from: string; to: string }[] }) {
  if (!ranges.length) return <p className={styles.muted}>—</p>;
  return (
    <ul className={styles.ranges}>
      {ranges.map(range => (
        <li key={range.from}>{range.from === range.to
          ? date(range.from)
          : `${date(range.from)} – ${date(range.to)}`}</li>
      ))}
    </ul>
  );
}

async function loadCoverage(): Promise<Coverage | null> {
  try {
    const { data, error } = await createAdminClient()
      .rpc("get_marketplace_sales_history_days")
      .abortSignal(AbortSignal.timeout(8_000));
    if (error || !data || !Array.isArray(data.days)) {
      console.error("[SALES HISTORY COVERAGE]", error?.code ?? "invalid_response");
      return null;
    }
    return data as Coverage;
  } catch {
    return null;
  }
}

export default async function SalesHistoryPage() {
  if (!await canImportSalesHistory()) redirect("/");
  const coverage = await loadCoverage();

  return (
    <main>
      <PageHeader variant="admin" title="История продаж" />
      <section className="section" aria-labelledby="sales-history-coverage-heading">
        <div className="section-header">
          <h2 className="section-title" id="sales-history-coverage-heading">Отчёты по дням</h2>
          {coverage?.from && (
            <p className={styles.period}>{date(coverage.from)} – {date(coverage.through)}</p>
          )}
        </div>
        {!coverage ? (
          <p role="alert">Не удалось проверить даты выгрузок. Обновите страницу и попробуйте ещё раз.</p>
        ) : !coverage.from ? (
          <p className={styles.muted}>Пока нет сохранённых выгрузок за завершённые дни.</p>
        ) : (
          <>
            <p className={styles.hint}>
              Период начинается с первой сохранённой даты по всем площадкам и заканчивается вчера.
              Учитываются автоматические выгрузки и импорт Excel.
            </p>
            <div className={styles.marketplaces}>
              {summarizeCoverage(coverage).map(marketplace => (
                <article key={marketplace.key} className={styles.marketplace}>
                  <h3>{marketplace.label}</h3>
                  <div className={styles.columns}>
                    <div>
                      <h4>Есть отчёты <span>{marketplace.presentCount}</span></h4>
                      <DateRanges ranges={marketplace.present} />
                      {marketplace.excelOnly.length > 0 && (
                        <details className={styles.excel}>
                          <summary>Только из Excel — {marketplace.excelOnly.length} дн.</summary>
                          <DateRanges ranges={marketplace.excelOnly.map(day => ({ from: day, to: day }))} />
                        </details>
                      )}
                    </div>
                    <div>
                      <h4>Нет отчётов <span>{marketplace.missingCount}</span></h4>
                      <DateRanges ranges={marketplace.missing} />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
      <SalesHistoryImport />
      <PromotionImport />
    </main>
  );
}
