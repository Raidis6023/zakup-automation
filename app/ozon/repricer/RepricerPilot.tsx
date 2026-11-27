"use client";

import { useState } from "react";
import type { PilotReport } from "@/lib/ozon/repricer-pilot";

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const moscowTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "medium",
});

export default function RepricerPilot({ canRun, offers, ceiling }: {
  canRun: boolean;
  offers: readonly { sku: string; offerId: string; target: number }[];
  ceiling: number;
}) {
  const [report, setReport] = useState<PilotReport>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function measure() {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/ozon/repricer", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Проверка уже выполняется или недоступна");
      setReport(body);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось получить отчёт");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="section">
      <p>Контрольный режим. Предельная цена в расчёте ограничена {rubles.format(ceiling)}.</p>
      {canRun ? (
        <button type="button" disabled={pending} onClick={measure}>
          {pending ? "Ozon формирует отчёт…" : "Снять замер"}
        </button>
      ) : <p>Запуск замера доступен администратору.</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <p role="status">
          Запрос от {moscowTime.format(new Date(report.requestedAt))} МСК. Отчёт получен за {Math.ceil(report.durationMs / 1000)} с.
        </p>
      )}
      {report?.rows.some((row) => row.buyerColumn === "Цена на сайте") &&
        <p>Для столбца «Цена на сайте» сверяем зелёную цену с московской витриной.</p>}
      <div className="ozon-daily-table-shell">
        <table className="ozon-daily-table">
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
                  <td>{decision}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
