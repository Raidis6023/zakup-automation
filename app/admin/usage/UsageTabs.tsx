"use client";

import { useEffect, useState } from "react";
import type { HttpReport } from "@/lib/api-usage/http";
import UsageClient from "./UsageClient";

export default function UsageTabs({ today }: { today: string }) {
  const [http, setHttp] = useState(false);
  return <>
    <div className="usage-toolbar usage-tabs" role="group" aria-label="Вид статистики">
      <button aria-pressed={!http} onClick={() => setHttp(false)}>Инструменты и планировщик</button>
      <button aria-pressed={http} onClick={() => setHttp(true)}>Серверные обработчики</button>
    </div>
    {http ? <HttpUsage/> : <UsageClient today={today}/>}
  </>;
}

const number = (value: number) => value.toLocaleString("ru-RU");
const time = (value: number) => value ? new Date(value).toLocaleString("ru-RU", {
  timeZone: "Asia/Krasnoyarsk", dateStyle: "short", timeStyle: "medium",
}) : "—";
const breakdown = (values: Record<string, number>) => Object.entries(values)
  .map(([name, count]) => <div key={name}>{name} × {number(count)}</div>);

function HttpUsage() {
  const [days, setDays] = useState(7);
  const [refresh, reload] = useState(0);
  const [data, setData] = useState<HttpReport>();
  const [error, setError] = useState("");
  const [watch, setWatch] = useState(false);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const cancel = new AbortController();
    fetch("/api/admin/usage?view=http&days=" + days, { cache: "no-store", signal: cancel.signal })
      .then(async response => {
        if (!response.ok) throw Error(response.status === 403 ? "Требуются права администратора." : "Не удалось прочитать статистику.");
        const report = await response.json();
        if (!Array.isArray(report?.rows)) throw Error("Нет данных отчёта.");
        if (!cancel.signal.aborted) setData(report);
      })
      .catch(reason => { if (!cancel.signal.aborted) setError(reason.message); });
    return () => cancel.abort();
  }, [days, refresh]);

  const rows = data?.rows ?? [];
  const watched = new Set(rows.filter(r => r.purpose).map(r => r.path));
  const scope = rows.filter(r => (!watch || r.purpose) &&
    [r.path, r.purpose, r.method].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const paths = new Set(scope.map(r => r.path));
  const used = new Set(scope.filter(r => r.calls).map(r => r.path));
  const visible = scope.filter(r => filter === "idle" ? !used.has(r.path) : filter === "active" ? r.calls :
    filter === "errors" ? r.errors : true).sort((a, b) => b.calls - a.calls || a.path.localeCompare(b.path));
  const observed = !!data?.observed;
  const state = !data?.enabled ? "Сбор отключён" : data.live ? "Сбор работает" : "Нет свежих данных";
  return <div className="usage" aria-busy={!data && !error}>
    <section className="usage-panel">
      <div className="usage-toolbar">
        <h2>Обращения к API</h2>
        {data && <span className="usage-state" data-state={data.live ? "ok" : "gap"}>{state}</span>}
        <div className="usage-period usage-right">
          {[1, 7, 30, 90].map(n => <button key={n} aria-pressed={days === n} onClick={() => {
            if (n !== days) { setData(undefined); setError(""); setDays(n); }
          }}>{n === 1 ? "Сегодня" : n + " дней"}</button>)}
        </div>
        <button onClick={() => { setError(""); setData(undefined); reload(v => v + 1); }}>Обновить</button>
      </div>
      {error ? <p role="alert" className="usage-error">{error}</p> : !data ? <p role="status">Загрузка…</p> : <>
        <p>Период {data.from} — {data.to} · Красноярск (UTC+7) · Наблюдение с {time(data.start)} по {time(data.last)}</p>
        <p className="usage-tip">Минут с данными {number(data.observed)} · Без данных {number(data.missing)}.
          Отсутствие обращений не доказывает, что адрес можно удалить.</p>
        {data.unreadable > 0 && <p role="alert" className="usage-error">Пропущено файлов журнала — {data.unreadable}. Итоги неполные.</p>}
        <details><summary>Как читать отчёт</summary>
          <p>Учитываются HTTP-запросы к известным адресам и методам за последние 90 дней. Прямые вызовы функций внутри сервера сюда не входят.
            Источник определён приблизительно по заголовкам. Код HTTP показывает результат передачи ответа. Для проверки бизнес-операции откройте историю логов.</p>
          <p>Ошибки включают ответы 4xx, 5xx и обрывы соединения. Время измеряется до окончания ответа.
            Сбор работает отдельно от статистики сотрудников. Обновление отчёта тоже вызывает API.</p>
        </details>
      </>}
    </section>
    {data && <section className="usage-panel usage-results">
      <div className="usage-toolbar">
        <button aria-pressed={!watch} onClick={() => setWatch(false)}>Все адреса</button>
        <button aria-pressed={watch} onClick={() => setWatch(true)}>На проверке · {watched.size}</button>
        <input type="search" aria-label="Поиск по адресу, методу или назначению" placeholder="Адрес, метод или назначение"
          value={query} onChange={e => setQuery(e.target.value)}/>
        <select aria-label="Фильтр обращений" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">Все методы</option>
          <option value="active">С обращениями</option>
          <option value="idle" disabled={!observed}>Адреса без обращений</option>
          <option value="errors">С ошибками</option>
        </select>
      </div>
      <p aria-live="polite">Адресов в выборке <b>{paths.size}</b> · С обращениями <b>{observed ? used.size : "—"}</b> · Без обращений <b>{observed ? paths.size - used.size : "—"}</b> ·
        В таблице {visible.length} строк · Запросов <b>{observed ? number(visible.reduce((n, row) => n + row.calls, 0)) : "—"}</b></p>
      <div className="usage-scroll">
        <table className="usage-http">
          <thead><tr>{["Адрес и назначение", "Метод", "Запросы", "Последний запрос", "HTTP", "Ошибки", "Источник", "Среднее, мс", "Макс., мс"]
            .map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
          <tbody>{visible.map(row => <tr className="usage-row" key={row.path + row.method}>
            <td><code>{row.path}</code>{row.purpose && <small>{row.purpose}</small>}</td>
            <td>{row.method}</td><td><b>{observed ? number(row.calls) : "—"}</b></td>
            <td>{time(row.last)}</td><td>{row.calls ? breakdown(row.statuses) : "—"}</td>
            <td className={row.errors ? "usage-error" : ""}>{observed ? number(row.errors) : "—"}</td>
            <td>{row.calls ? breakdown(row.sources) : "—"}</td>
            <td>{row.calls ? number(Math.round(row.totalMs / row.calls)) : "—"}</td>
            <td>{row.calls ? number(row.maxMs) : "—"}</td>
          </tr>)}
          {!visible.length && <tr><td colSpan={9}>По заданным условиям нет строк.</td></tr>}</tbody>
        </table>
      </div>
    </section>}
  </div>;
}
