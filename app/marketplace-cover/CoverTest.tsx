"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Window } from "@/lib/marketplace-cover/timing";

type Test = {
  id: string;
  article: string;
  gallery: { photos: string[] };
  alternate: string;
  windows: Window[];
  stopped: boolean;
  next_at: string | null;
  sent: "A" | "B";
  sent_at: string | null;
  error: string | null;
};

const emptyWindow = () => ({ start: "", end: "" });
const time = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Krasnoyarsk", dateStyle: "short", timeStyle: "short" });

function preview(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function Photo({ title, url }: { title: string; url: string }) {
  return (
    <figure className="m-0 rounded-lg border border-current/20 p-3">
      <figcaption className="mb-2 font-medium">{title}</figcaption>
      {url ? <img className="h-64 w-full object-contain" src={url} alt={title} referrerPolicy="no-referrer" />
        : <div className="grid h-64 place-items-center opacity-70">Фото не выбрано</div>}
    </figure>
  );
}

export default function CoverTest({ market }: { market: string }) {
  const endpoint = "/api/marketplace-cover-tests?market=" + encodeURIComponent(market);
  const [article, setArticle] = useState("");
  const [primary, setPrimary] = useState("");
  const [alternate, setAlternate] = useState("");
  const [windows, setWindows] = useState<Window[]>([emptyWindow()]);
  const [tests, setTests] = useState<Test[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [allowed, setAllowed] = useState(false);

  const call = useCallback(async (suffix = "", payload?: object) => {
    const response = await fetch(endpoint + suffix, payload ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    } : { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос.");
    return data;
  }, [endpoint]);

  const refresh = useCallback(async () => {
    const data = await call();
    setTests(data.tests);
    setAllowed(true);
  }, [call]);

  useEffect(() => {
    refresh().catch(error => setError(error.message));
  }, [refresh]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Не удалось выполнить запрос.");
    } finally {
      setBusy(false);
    }
  }

  function loadPhoto() {
    void run(async () => {
      setPrimary("");
      const data = await call("&article=" + encodeURIComponent(article.trim()));
      setPrimary(data.primary);
    });
  }

  function uploadPhoto(photo: File) {
    void run(async () => {
      if (photo.size > 4 * 1024 * 1024) throw new Error("Загрузите файл до 4 МБ.");
      const form = new FormData();
      form.append("photo", photo);
      const response = await fetch(endpoint, { method: "POST", body: form });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Не удалось загрузить фото B.");
      setAlternate(data.url);
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      await call("", { article, primary, alternate, windows });
      setPrimary("");
      setAlternate("");
      setWindows([emptyWindow()]);
      setNotice("Расписание сохранено.");
      await refresh();
    });
  }

  const input = "rounded-md border border-current/30 bg-transparent px-3 py-2";
  const button = input + " cursor-pointer disabled:cursor-default disabled:opacity-40";
  return (
    <div className="grid gap-6">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {allowed && <>
        {market === "wildberries" && <div>
          <button className={button} type="button" disabled={busy} onClick={() => void run(async () => {
            await call("&check=content");
            setNotice("WB принял токен для категории «Контент». В токене разрешена запись.");
          })}>Проверить доступ к смене фото</button>
        </div>}
        <form className="grid gap-4" onSubmit={save}>
          <fieldset className="grid gap-4" disabled={busy}>
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1">
                {market === "wildberries" ? "Артикул WB (nmID)" : "Артикул продавца"}
                <input className={input} value={article} maxLength={255}
                  onChange={event => { setArticle(event.target.value); setPrimary(""); }} required />
              </label>
              <button className={button} type="button" disabled={!article.trim()} onClick={loadPhoto}>
                Загрузить действующее фото
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Photo title="A · Действующее фото" url={primary} />
              <Photo title="B · Фото для теста" url={preview(alternate)} />
            </div>
            <label className="grid gap-1">
              Загрузить фото B (JPG или PNG, до 4 МБ)
              <input className={input} type="file" accept="image/jpeg,image/png" onChange={event => {
                const photo = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (photo) uploadPhoto(photo);
              }} />
            </label>
            <label className="grid gap-1">
              Публичная HTTPS-ссылка на фото B
              <input className={input} type="url" value={alternate} maxLength={2000}
                onChange={event => setAlternate(event.target.value)} required />
            </label>
            <div className="grid gap-2">
              <h2 className="font-semibold">Интервалы показа фото B · Красноярск (UTC+7)</h2>
              <p>В остальное время используется фото A. Публикация на витрине может задерживаться.</p>
              {windows.map((window, index) => (
                <div key={index} className="flex flex-wrap items-end gap-2">
                  {(["start", "end"] as const).map(field => (
                    <label className="grid gap-1" key={field}>
                      {field === "start" ? "Начало" : "Конец"}
                      <input className={input} type="datetime-local" value={window[field]} required
                        onChange={event => setWindows(windows.map((item, i) =>
                          i === index ? { ...item, [field]: event.target.value } : item))} />
                    </label>
                  ))}
                  {windows.length > 1 && <button className={button} type="button"
                    onClick={() => setWindows(windows.filter((_, i) => i !== index))}>Убрать интервал</button>}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={button} type="button" disabled={windows.length >= 60}
                onClick={() => setWindows([...windows, emptyWindow()])}>Добавить интервал</button>
              <button className={button} disabled={!primary || !preview(alternate)}>Запланировать тест</button>
            </div>
          </fieldset>
        </form>

        <section className="grid gap-3" aria-label="Расписание тестов">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Расписание тестов</h2>
            <button className={button} disabled={busy} onClick={() => void run(refresh)}>Обновить статус</button>
          </div>
          {!tests.length && <p>Запланированных тестов пока нет.</p>}
          {tests.map(test => (
            <details key={test.id} className="rounded-lg border border-current/20 p-3">
              <summary className="cursor-pointer font-medium">
                {test.article} · {test.error ? "Ошибка" : test.stopped ? (test.next_at ? "Останавливается" : "Остановлен")
                  : test.next_at ? "По расписанию" : "Завершён"}
              </summary>
              <div className="mt-3 grid gap-3">
                <div className="grid grid-cols-2 gap-3">
                  <Photo title="A · Исходное фото" url={test.gallery.photos[0]} />
                  <Photo title="B · Фото для теста" url={test.alternate} />
                </div>
                <ul>
                  {test.windows.map(window => <li key={window.start}>
                    B · {time.format(new Date(window.start))} — {time.format(new Date(window.end))}
                  </li>)}
                </ul>
                {test.sent_at && <p>Последнее отправленное фото {test.sent} · {time.format(new Date(test.sent_at))}</p>}
                {test.next_at && <p>Следующее действие · {time.format(new Date(test.next_at))}</p>}
                {test.error && <p role="alert">{test.error}</p>}
                {test.next_at && !test.stopped && <div>
                  <button className={button} disabled={busy} onClick={() => void run(async () => {
                    await call("", { action: "stop", id: test.id });
                    await refresh();
                  })}>Остановить и вернуть A</button>
                </div>}
              </div>
            </details>
          ))}
        </section>
      </>}
    </div>
  );
}
