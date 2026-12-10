"use client";

import { useActionState, useState } from "react";
import { importSalesHistory } from "../../sales-history-import-action";

export default function SalesHistoryImport() {
  const [result, action, pending] = useActionState(importSalesHistory, { ok: false, message: "" });
  const [marketplace, setMarketplace] = useState("wildberries");
  const isWb = marketplace === "wildberries";
  return (
    <section className="section" aria-labelledby="sales-history-import-heading">
      <div className="section-header">
        <h2 className="section-title" id="sales-history-import-heading">Импорт из Excel</h2>
      </div>
      <form className="transport-form" action={action}>
        <label className="input-group">
          <span className="input-label">Маркетплейс</span>
          <select className="input" name="marketplace" value={marketplace}
            onChange={event => setMarketplace(event.currentTarget.value)} disabled={pending}>
            <option value="wildberries">Wildberries</option>
            <option value="ozon">Ozon</option>
            <option value="yandex_market">Яндекс Маркет</option>
          </select>
        </label>
        {isWb ? (
          <label className="input-group">
            <span className="input-label">Кабинет WB</span>
            <select className="input" name="scope" required defaultValue="" disabled={pending}>
              <option value="" disabled>Выберите кабинет</option>
              <option value="ip">ИП</option>
              <option value="iris">ИРИС</option>
              <option value="combined">Оба кабинета в одном отчёте</option>
              <option value="unspecified">Кабинет не указан</option>
            </select>
          </label>
        ) : (
          <label className="input-group">
            <span className="input-label">Кабинет</span>
            <input className="input" value="ХоумУют" readOnly />
          </label>
        )}
        <label className="input-group">
          <span className="input-label">{isWb ? "Отчёт WB по дням (.xlsx)" : "Продажи по дням (.xlsx)"}</span>
          <input key={marketplace} type="file" name="file" accept=".xlsx" className="input" required disabled={pending} />
        </label>
        <button className="primary-button" type="submit" disabled={pending}>
          {pending ? "Сохраняем…" : "Импортировать продажи"}
        </button>
      </form>
      <p>{isWb ? "Выберите отчёт WB с листом report." : marketplace === "ozon"
        ? "Выберите исходный отчёт Ozon «По товарам» с разбивкой по дням."
        : "Выберите исходный отчёт Яндекс Маркета с листом «Транзакции по заказам и товарам»."}</p>
      {result.message && <p role={result.ok ? "status" : "alert"}>{result.message}</p>}
    </section>
  );
}
