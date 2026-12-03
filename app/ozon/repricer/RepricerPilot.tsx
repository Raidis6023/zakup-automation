"use client";

import { useEffect, useState } from "react";
import type { PilotReport } from "@/lib/ozon/repricer-pilot";
import styles from "./repricer.module.css";

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const moscowTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "medium",
});

export default function RepricerPilot({ canRun, offers }: {
  canRun: boolean;
  offers: readonly { sku: string; offerId: string; target: number }[];
}) {
  const [report, setReport] = useState<PilotReport>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [retryAt, setRetryAt] = useState(0);

  useEffect(() => {
    if (!retryAt) return;
    const timeout = window.setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [retryAt]);

  async function measure() {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/ozon/repricer", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      const body = await response.json();
      if (body.retryAt) setRetryAt(Date.parse(body.retryAt));
      if (body.last) setReport(body.last);
      if (!response.ok) throw new Error(body.error ?? "Проверка уже выполняется или недоступна");
      setReport(body);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось получить отчёт");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className={styles.panel}>
      <div className={styles.toolbar}><div><h2>Контроль цен</h2><p>Замер и расчёт повышения по каждому товару</p></div>
      {canRun ? (
        <button type="button" className={styles.button} disabled={pending || Boolean(retryAt)} onClick={measure}>
          {pending ? "Ozon формирует отчёт…" : "Обновить цены"}
        </button>
      ) : <p>Запуск замера доступен администратору.</p>}
      </div>
      {retryAt > 0 && <p className={styles.note}>Следующий замер после {moscowTime.format(new Date(retryAt))} МСК.</p>}
      {error && <p role="alert" className={styles.alert}>{error}</p>}
      {report && (
        <p role="status">
          Запрос от {moscowTime.format(new Date(report.requestedAt))} МСК. Отчёт получен за {Math.ceil(report.durationMs / 1000)} с.
        </p>
      )}
      {report?.rows.some((row) => row.buyerColumn === "Цена на сайте") &&
        <p>Для столбца «Цена на сайте» сверяем зелёную цену с московской витриной.</p>}
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Артикул</th><th>SKU</th><th>Цель</th><th>Порог повышения</th>
              <th>Цена из отчёта</th><th>Цена продавца из отчёта</th><th>Решение</th>
            </tr>
          </thead>
          <tbody>
            {offers.map((offer) => {
              const row = report?.rows.find((entry) => entry.sku === offer.sku);
              let decision = "Ожидает замера";
              if (row && !row.belowTarget) decision = "Пропустить";
              if (row?.belowTarget) {
                if (row.proposal !== null) decision = "Расчёт повышения до " + rubles.format(row.proposal);
                else decision = row.sellerPrice === null ? "Нужна цена продавца" : "Достигнут потолок";
              }
              return (
                <tr key={offer.sku}>
                  <td>{offer.offerId}</td><td>{offer.sku}</td><td>{rubles.format(offer.target)}</td>
                  <td>{rubles.format(offer.target * 0.99)}</td>
                  <td>{row ? rubles.format(row.buyerPrice) + " · " + row.buyerColumn : "—"}</td>
                  <td>{row?.sellerPrice != null ? rubles.format(row.sellerPrice) + " · " + row.sellerColumn : "—"}</td>
                  <td><span className={styles.decision} data-raise={row?.belowTarget || undefined}>{decision}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
