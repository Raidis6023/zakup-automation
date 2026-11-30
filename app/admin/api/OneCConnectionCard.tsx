"use client";

import { useState } from "react";
import Button from "../../ui/Button";

const endpoint = "/api/v1/1c/export";
const datasets = [
  { code: "finance", title: "Финансовые отчёты", caption: "Ozon, Wildberries, Яндекс Маркет" },
  { code: "sales", title: "Продажи по дням", caption: "Продажи по товарам и периодам" },
  { code: "products", title: "ЕНОТ / номенклатура", caption: "Артикулы и привязка к ЕНОТ" },
  { code: "stocks", title: "Остатки", caption: "АВЕДЭКС и ОХ ИП Бабушкиной отдельно" },
] as const;

export default function OneCConnectionCard({ configured }: { configured: boolean }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(new URL(endpoint, window.location.origin).href);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <article className="api-settings-card api-settings-card--wide" aria-label="Интеграция с 1С">
      <div className="api-settings-card-head">
        <div className="api-settings-service">
          <span className="api-settings-service-icon" aria-hidden="true">1С</span>
          <div><h2>Интеграция с 1С</h2><p>Передача данных из ПАНДЫ в 1С</p></div>
        </div>
        <div className={`api-settings-verification is-${configured ? "neutral" : "warning"}`}>
          <strong>{configured ? "Обмен не проверен" : "Обмен недоступен"}</strong>
          <span>{configured ? "Требуется проверка из 1С." : "Для подключения настройте ключ на сервере."}</span>
        </div>
        <div className="api-settings-status-wrap">
          <span className={`api-settings-status ${configured ? "is-ready" : "is-partial"}`}>
            <span className="api-settings-status-dot" />
            {configured ? "Ключ настроен" : "Ключ не настроен"}
          </span>
        </div>
      </div>
      <div className="api-own-content">
        <div className="api-own-address">
          <div className="api-own-address-value">
            <strong>Адрес подключения</strong>
            <code>{endpoint}</code>
          </div>
          <Button variant="secondary" onClick={() => void copyAddress()}>
            {copyState === "copied" ? "Скопировано" : "Копировать адрес"}
          </Button>
        </div>
        {copyState !== "idle" && <span className="api-own-copy-status" role="status">
          {copyState === "copied" ? "Полный адрес скопирован." : "Не удалось скопировать. Используйте адрес сайта и указанный путь."}
        </span>}
        <strong className="api-own-heading">Доступные наборы данных</strong>
        <div className="api-own-datasets">
          {datasets.map(({ code, title, caption }) => (
            <div className="api-own-dataset" key={code}>
              <strong>{title}</strong>
              <span>{caption}</span>
              <code>dataset={code}</code>
            </div>
          ))}
        </div>
        <details className="api-own-technical">
          <summary>Для программиста 1С</summary>
          <p>Запрос GET, авторизация отдельным ключом в заголовке <code>Authorization: Bearer &lt;ключ&gt;</code>. Только чтение.</p>
          <code>GET {endpoint}?dataset=products</code>
          <p>Параметры и примеры запросов: <code>docs/1c-export-v1.md</code> в репозитории.</p>
        </details>
      </div>
    </article>
  );
}
