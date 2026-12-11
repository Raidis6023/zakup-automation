"use client";

import { useEffect, useState, type FormEvent } from "react";
import { maxDays, type Market } from "@/lib/order-heatmap";
import styles from "./heatmap.module.css";
import Button from "../ui/Button";
import { DateField, ChoiceField } from "../ui/WorkspaceDateFields";

type Series = { hours: number[]; cancelled: number[]; cancellationTimes: number[]; undated: number };
type Selection = { from: string; to: string; zone: string; article: string };
type Result = { overall: Series; selected: Series | null };
const format = (n: number) => n.toLocaleString("ru-RU");

function HourlyChart({ title, data, selection, label }: {
  title: string; data: Series; selection: Selection; label: string;
}) {
  const peak = Math.max(1, ...data.hours, ...data.cancelled);
  const orders = data.hours.reduce((sum, count) => sum + count, 0);
  const cancellations = data.cancelled.reduce((sum, count) => sum + count, 0);
  const timestamp = new Intl.DateTimeFormat("ru-RU", {
    timeZone: selection.zone === "msk" ? "Europe/Moscow" : "Asia/Krasnoyarsk",
    dateStyle: "short", timeStyle: "medium",
  });

  return (
    <section className={styles.panel}>
      <div className={styles.chartHeader}>
        <div><h2>{title}</h2><p>{selection.from} — {selection.to} · {selection.zone === "msk" ? "Москва" : "Красноярск"}</p></div>
        <div className={styles.legend}><span>{label} <strong>{format(orders)}</strong></span>
          <span>{label === "Заказано, шт." ? "Отменено, шт." : "Отмены"} <strong>{format(cancellations)}</strong></span></div>
      </div>
      <div className={styles.scroll}>
        <ol className={styles.chart} aria-label={title + " по часам"}>
          {data.hours.map((count, hour) => {
            const time = String(hour).padStart(2, "0") + ":00";
            const cancelled = data.cancelled[hour];
            const caption = time + " · " + label + ": " + count + " · Отмены: " + cancelled;
            return (
              <li key={hour} className={styles.column} title={caption} aria-label={caption}>
                <div className={styles.track}>
                  <span className={styles.bar} style={{ height: 100 * count / peak + "%" }} />
                  <span className={styles.redBar} style={{ height: 100 * cancelled / peak + "%" }} />
                </div>
                <span className={styles.hour}>{time}</span>
                <span className={styles.counts}>{count}<span> / {cancelled}</span></span>
              </li>
            );
          })}
        </ol>
      </div>
      {data.undated > 0 && <p className={styles.note}>Отмены без времени в источнике: {format(data.undated)}.</p>}
      {cancellations > 0 && (
        <details className={styles.events}>
          <summary>Время каждой отмены</summary>
          <ol>{data.cancellationTimes.map((time, index) => <li key={index}>{timestamp.format(time)}</li>)}</ol>
        </details>
      )}
    </section>
  );
}

export default function HeatmapChart({ market, label, articleLabel, source, from, to }: {
  market: Market; label: string; articleLabel: string; source: string; from: string; to: string;
}) {
  const [selection, setSelection] = useState<Selection>({ from, to, zone: "krsk", article: "" });
  const [draft, setDraft] = useState({ from, to, zone: "krsk" });
  const [job, setJob] = useState(0);
  const [result, setResult] = useState<{ data: Result; selection: Selection }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [requestSource,setRequestSource]=useState<"period"|"article">("period");

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const query = new URLSearchParams({ market, ...selection });
        const response = await fetch("/api/marketplace-heatmap?" + query, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить заказы.");
        if (data.overall?.hours?.length !== 24 || data.overall?.cancelled?.length !== 24) {
          throw new Error("Получен неполный почасовой отчёт.");
        }
        if (!controller.signal.aborted) setResult({ data, selection });
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Не удалось загрузить заказы.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void read();
    return () => controller.abort();
  }, [market, selection, job]);

  function load(next: Selection, source: "period"|"article") {
    setRequestSource(source);
    setLoading(true);
    setError("");
    setSelection(next);
    setJob(value => value + 1);
  }

  function changeDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    load({ ...draft, article: selection.article }, "period");
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const article = String(new FormData(event.currentTarget).get("article") ?? "").trim();
    if (article) load({ ...selection, article }, "article");
  }

  return (
    <div className={styles.stack}>
      <form className={styles.panel} onSubmit={changeDates}>
        <fieldset className={styles.filters} disabled={loading}>
          <div className={styles.field}><span>С даты</span><DateField value={draft.from} required disabled={loading} aria-label="С даты" onChange={event => setDraft(current => ({ ...current, from: event.target.value }))} /></div>
          <div className={styles.field}><span>По дату</span><DateField value={draft.to} required disabled={loading} aria-label="По дату" onChange={event => setDraft(current => ({ ...current, to: event.target.value }))} /></div>
          <div className={styles.field}><span>Часовой пояс</span><ChoiceField variant="field" value={draft.zone} disabled={loading} label="Часовой пояс"
            options={[{value:"krsk",label:"Красноярск (UTC+7)"},{value:"msk",label:"Москва (UTC+3)"}]}
            onChange={zone => setDraft(current => ({ ...current, zone }))} /></div>
          <Button type="submit" disabled={loading}>Обновить графики</Button>
        </fieldset>
        <p className={styles.note}>До {maxDays} дней. {source}</p>
        {requestSource==="period"&&loading&&<p role="status" className={styles.note}>Загружаем заказы и отмены…</p>}
        {requestSource==="period"&&error&&<p role="alert" className={styles.alert}>{error}</p>}
      </form>
      {result && <HourlyChart title="Все артикулы" data={result.data.overall} selection={result.selection} label={label} />}
      <form className={styles.panel} onSubmit={search}>
        <fieldset className={styles.filters} disabled={loading}>
          <label className={styles.article}>{articleLabel}<input className="workspace-search-field" name="article" type="search" maxLength={160} required /></label>
          <Button type="submit" disabled={loading}>Найти артикул</Button>
        </fieldset>
        {requestSource==="article"&&loading&&<p role="status" className={styles.note}>Загружаем данные артикула…</p>}
        {requestSource==="article"&&error&&<p role="alert" className={styles.alert}>{error}</p>}
      </form>
      {result?.data.selected && <HourlyChart title={result.selection.article} data={result.data.selected}
        selection={result.selection} label={label} />}
    </div>
  );
}
