"use client";

import { useState, type FormEvent } from "react";
import { maxDays, type Market } from "@/lib/order-heatmap";
import styles from "./heatmap.module.css";

type Result = { hours: number[]; article: string; from: string; to: string; zone: string };

export default function HeatmapChart({ market, label, articleLabel, source, from, to }: {
  market: Market; label: string; articleLabel: string; source: string; from: string; to: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    const form = new FormData(event.currentTarget);
    const selection = {
      article: String(form.get("article") ?? "").trim(),
      from: String(form.get("from") ?? ""),
      to: String(form.get("to") ?? ""),
      zone: String(form.get("zone") ?? ""),
    };
    setLoading(true);
    setResult(null);
    setError("");
    try {
      const query = new URLSearchParams({ market, ...selection });
      const response = await fetch("/api/marketplace-heatmap?" + query);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить заказы.");
      if (!Array.isArray(data.hours) || data.hours.length !== 24) throw new Error("Получен неполный почасовой отчёт.");
      setResult({ hours: data.hours, ...selection });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось загрузить заказы.");
    } finally {
      setLoading(false);
    }
  }

  const total = result?.hours.reduce((sum, count) => sum + count, 0) ?? 0;
  const peak = Math.max(1, ...(result?.hours ?? []));
  return (
    <section className={"card " + styles.card} aria-label="Заказы по часам">
      <form onSubmit={submit}>
        <fieldset className={styles.filters} disabled={loading}>
          <label>{articleLabel}<input name="article" type="text" maxLength={160} required /></label>
          <label>С даты<input name="from" type="date" defaultValue={from} required /></label>
          <label>По дату<input name="to" type="date" defaultValue={to} required /></label>
          <label>Часовой пояс<select name="zone" defaultValue="krsk">
            <option value="krsk">Красноярск (UTC+7)</option>
            <option value="msk">Москва (UTC+3)</option>
          </select></label>
          <button type="submit" className={styles.submit}>Показать</button>
        </fieldset>
      </form>
      <p className={styles.note}>До {maxDays} дней за запрос. {source}</p>
      {loading && <p role="status">Загружаем заказы…</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <h2>{label} · {total.toLocaleString("ru-RU")}</h2>
          <p className={styles.note}>
            {result.article} · {result.from} — {result.to} · {result.zone === "msk" ? "МСК" : "Красноярск"}
          </p>
          {total === 0 && <p role="status">За выбранный период по этому артикулу записи не найдены.</p>}
          <div className={styles.scroll}>
            <ol className={styles.chart} aria-label={label + " по часам"}>
              {result.hours.map((count, hour) => {
                const time = String(hour).padStart(2, "0") + ":00";
                return (
                  <li key={hour} className={styles.column} aria-label={time + " — " + count}>
                    <div className={styles.track} title={time + " — " + count}>
                      <span className={styles.bar} style={{ height: (100 * count / peak) + "%" }} />
                      <span className={styles.value}>{count.toLocaleString("ru-RU")}</span>
                    </div>
                    <span className={styles.hour}>{time}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        </>
      )}
    </section>
  );
}
