"use client";
import { DiscussionLinks } from "../messenger/DiscussionLinks";
import { ShareToChat } from "../messenger/ShareToChat";
import { useLayoutEffect, useRef, useState, useEffect, type ReactNode } from "react";
import {
  api,
  attach,
  dateKey,
  departments,
  errorText,
  inDept,
  iso,
  levels,
  remember,
  stored,
  type Context,
  type Task,
  type LinkInfo,
  type Level,
} from "./crm";
import "./crm.css";

export function Sheet({
  label,
  onClose,
  busy,
  children,
  wide = false,
}: {
  label: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLElement>("[data-initial]")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={"pcrm crm-sheet" + (wide ? " crm-detail" : "")}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="crm-sheet-body">
        <header>
          <h2>{label}</h2>
          <button className="crm-x" aria-label="Закрыть" type="button" disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
function initial(c: Context, t?: Task, link?: LinkInfo) {
  return {
    title: t?.title ?? link?.title ?? "",
    description: t?.description ?? "",
    urgency: t?.urgency ?? ("current" as Level),
    target_department: t?.target_department ?? c.department,
    assignee_id: t?.assignee_id ?? "",
    due: t?.due_at ? dateKey(t.due_at) : "",
    repeat_days: t?.repeat_days ?? 0,
    remind_minutes: t?.remind_minutes ?? 60,
    helpers: t?.helpers ?? [],
    followers: t?.followers ?? [],
    checklist: t?.checklist ?? [],
  };
}
type Draft = ReturnType<typeof initial>;
export function TaskComposer({
  ctx,
  task,
  link,
  onClose,
  onSaved,
}: {
  ctx: Context;
  task?: Task;
  link?: LinkInfo;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const key = "panda:tasks:" + ctx.user_id + ":" + ctx.mode;
  const [baseVersion] = useState(task?.updated_at);
  const draftKey = key + ":draft:" + (link?.path ?? "board");
  const [v, set] = useState<Draft>(() =>
    task ? initial(ctx, task) : stored(draftKey, initial(ctx, undefined, link)),
  );
  const [templates, setTemplates] = useState<Draft[]>(() => stored(key + ":templates", []));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [created, setCreated] = useState("");
  const topic = link?.participantIds;
  const candidates = topic ? ctx.members.filter(m=>topic.includes(m.id) && m.department!=="admin" && departments[m.department]) : [];
  const people = ctx.members.filter((m) => (!topic || topic.includes(m.id)) && v.target_department !== "admin" && inDept(m.department, v.target_department));
  const patch = (x: Partial<Draft>) => set((prev) => ({ ...prev, ...x }));
  const changeDept = (value: string) =>
    patch({ target_department: value, assignee_id: "", helpers: [], followers: [] });
  const saveDraft = () => {
    if (!remember(draftKey, v)) {
      setError("В браузере недоступно сохранение");
      return;
    }
    onClose();
  };
  function template() {
    const next = [
      {
        ...v,
        due: "",
        assignee_id: "",
        helpers: [],
        followers: [],
        checklist: v.checklist.map((x) => ({ ...x, done: false })),
      },
      ...templates.filter((x) => x.title !== v.title),
    ].slice(0, 20);
    if (!remember(key + ":templates", next)) {
      setError("Сохранить шаблон не удалось");
      return;
    }
    setTemplates(next);
    setNotice("Шаблон сохранён в этом браузере");
  }
  async function submit() {
    if (busy || !v.title.trim()) return;
    setBusy(true);
    setError("");
    let id = created;
    try {
      if (!id) {
        const result = await api<{ id: string }>(ctx.mode, task ? "edit" : "create", {
          ...v,
          id: task?.id,
          version: baseVersion,
          due_at: iso(v.due),
          checklist: v.checklist.filter((x) => x.title.trim()),
          related_path: link?.path,
          related_label: link?.label.slice(0, 250),
        });
        id = result.id;
        setCreated(id);
        if (!task) remember(draftKey, null);
        window.dispatchEvent(new Event("workspace-tasks-updated"));
      }
      for (const file of files) {
        await attach(ctx, id, file);
        setFiles((old) => old.filter((x) => x !== file));
      }
      onSaved(id);
    } catch (e) {
      setError((id ? "Задача сохранена. " : "") + errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      label={
        task
          ? "Редактировать задачу"
          : topic ? "Задача из обсуждения" : link?.path.startsWith("/messenger")
            ? "Задача из сообщения"
            : "Новая задача"
      }
      busy={busy}
      onClose={() => (created ? onSaved(created) : onClose())}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={busy || !!created} className="crm-fields">
          {!task && !topic && templates.length > 0 && (
            <label>
              По шаблону
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) set(templates[Number(e.target.value)]);
                }}
              >
                <option value="">Выберите шаблон</option>
                {templates.map((x, i) => (
                  <option key={i} value={i}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Название
            <input
              data-initial
              required
              maxLength={500}
              placeholder="Что нужно сделать?"
              value={v.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </label>
          <label>
            Описание
            <textarea
              maxLength={12000}
              rows={3}
              placeholder="Какой результат нужен?"
              value={v.description}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </label>
          <div className="crm-pair">
            <label className="tasks-department-picker">
              Отдел
              <select
                disabled={!!task||!!topic}
                value={v.target_department}
                onChange={(e) => changeDept(e.target.value)}
              >
                {Object.entries(departments).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Исполнитель
              <select
                disabled={(!!task && task.status !== "not_started") || (!topic && v.target_department === "admin")}
                required={!!topic}
                value={v.assignee_id}
                onChange={(e) => {
                  const person=candidates.find(p=>p.id===e.target.value);
                  patch({assignee_id:e.target.value,...(person?{target_department:person.department,helpers:[],followers:[]}: {})});
                }}
              >
                <option value="">{topic?"Выберите участника":"Кто возьмёт в работу"}</option>
                {(topic?candidates:people).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Приоритет
            <select value={v.urgency} onChange={(e) => patch({ urgency: e.target.value as Level })}>
              {Object.entries(levels).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <div className="crm-pair">
            <label>
              Срок · Красноярск
              <input
                type="date"
                max="9999-12-31"
                value={v.due.slice(0, 10)}
                onChange={(e) =>
                  patch({ due: e.target.value ? e.target.value + "T" + (v.due.slice(11) || "18:00") : "" })
                }
              />
            </label>
            <label>
              Время
              <input
                type="time"
                disabled={!v.due}
                required={!!v.due}
                value={v.due.slice(11)}
                onChange={(e) => patch({ due: v.due.slice(0, 11) + e.target.value })}
              />
            </label>
          </div>
          {link && (
            <div className="crm-hint">
              {link.label}
              {link.path.startsWith("/messenger") &&
                " · Текст и файлы чата не копируются. Ссылка доступна только участникам."}
            </div>
          )}
          <details open={!!task}>
            <summary>Ещё · чек-лист, участники, файлы и повторы</summary>
            <div className="crm-fields">
              <div className="crm-pair">
                <label>
                  Напомнить
                  <select
                    value={v.remind_minutes}
                    onChange={(e) => patch({ remind_minutes: Number(e.target.value) })}
                  >
                    {[
                      [0, "В срок"],
                      [15, "За 15 минут"],
                      [60, "За час"],
                      [1440, "За сутки"],
                      [4320, "За 3 дня"],
                    ].map(([n, l]) => (
                      <option key={n} value={n}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Повтор после завершения
                  <select
                    disabled={!!topic}
                    value={v.repeat_days}
                    onChange={(e) => patch({ repeat_days: Number(e.target.value) })}
                  >
                    {[0, 1, 7, 14, 30].map((n) => (
                      <option key={n} value={n}>
                        {n === 0 ? "Без повтора" : n === 1 ? "Ежедневно" : "Каждые " + n + " дн."}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {(["helpers", "followers"] as const).map((k) => (
                <details key={k}>
                  <summary>
                    {k === "helpers" ? "Соисполнители" : "Наблюдатели"} · {v[k].length}
                  </summary>
                  {people.length === 0 && <small>Нет доступных сотрудников отдела</small>}
                  {people.map((p) => (
                    <label className="crm-check" key={p.id}>
                      <input
                        type="checkbox"
                        checked={v[k].includes(p.id)}
                        onChange={(e) =>
                          patch({
                            [k]: e.target.checked ? [...v[k], p.id] : v[k].filter((id) => id !== p.id),
                          })
                        }
                      />
                      {p.name}
                    </label>
                  ))}
                </details>
              ))}
              {v.checklist.map((s, i) => (
                <div className="crm-line" key={i}>
                  <input
                    aria-label={"Пункт " + (i + 1)}
                    maxLength={300}
                    placeholder="Пункт чек-листа"
                    value={s.title}
                    onChange={(e) =>
                      patch({
                        checklist: v.checklist.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)),
                      })
                    }
                  />
                  <button
                    type="button"
                    aria-label="Удалить пункт"
                    onClick={() => patch({ checklist: v.checklist.filter((_, j) => j !== i) })}
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                type="button"
                disabled={v.checklist.length >= 100}
                onClick={() => patch({ checklist: [...v.checklist, { title: "", done: false }] })}
              >
                + Пункт чек-листа
              </button>
              <label>
                Прикрепить файлы · до 20 МБ каждый
                <input type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
              </label>
              {!task && !topic && (
                <button type="button" disabled={!v.title.trim()} onClick={template}>
                  Сохранить как шаблон
                </button>
              )}
            </div>
          </details>
          <small>
            Видят постановщик и отдел «{departments[v.target_department]}».{" "}
            {files.length > 0 && "Файлы не сохраняются в черновике."}
          </small>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <footer>
          {!task && !created && (
            <button type="button" disabled={busy} onClick={saveDraft}>
              В черновики
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!task) remember(draftKey, null);
              if (created) onSaved(created);
              else onClose();
            }}
          >
            {created ? "Закрыть" : "Отмена"}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || (!!topic && !candidates.some(p=>p.id===v.assignee_id)) || !v.title.trim() || files.some((f) => f.size > 20971520)}
          >
            {busy ? "Сохранение…" : created ? "Повторить загрузку" : task ? "Сохранить" : "Создать задачу"}
          </button>
        </footer>
        {files.some((f) => f.size > 20971520) && <p role="alert">Есть файл больше 20 МБ</p>}
      </form>
    </Sheet>
  );
}

export function LinkedTask({ link, onClose }: { link: LinkInfo; onClose: () => void }) {
  const [ctx, setCtx] = useState<Context>(),
    [error, setError] = useState(""),
    [saved, setSaved] = useState("");
  useEffect(() => {
    let live = true;
    api<Context>("work", "snapshot")
      .then((x) => {
        if (live) setCtx(x);
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, []);
  if (saved)
    return (
      <Sheet label="Задача создана" onClose={onClose}>
        <div className="crm-line">
          <a href={"/tasks?task=" + saved}>Открыть задачу</a>
          <button onClick={onClose}>Готово</button>
        </div>
      </Sheet>
    );
  if (!ctx)
    return (
      <Sheet label="Новая задача" onClose={onClose}>
        <p role="status">{error || "Загрузка формы…"}</p>
      </Sheet>
    );
  return <TaskComposer ctx={ctx} link={link} onClose={onClose} onSaved={setSaved} />;
}
export function TaskLauncher({ label, code }: { label: string; code?: string }) {
  const [link, setLink] = useState<LinkInfo>();
  return (
    <>
      <button
        type="button"
        className="crm-launch"
        aria-label={"Создать задачу · " + label}
        title="Создать задачу"
        onClick={(e) => {
          e.stopPropagation();
          const url = new URL(location.href);
          url.search = "";
          if (code)
            url.searchParams.set(
              ["/ozon", "/wildberries", "/yandex-market"].includes(url.pathname)
                ? "focusStockDays"
                : "taskProduct",
              code,
            );
          setLink({ label, path: url.pathname + url.search, title: label + " — " });
        }}
      >
        + Задача
      </button>
      <ShareToChat label={label} code={code}/>
      {label.startsWith("Заказ в Китай")&&<DiscussionLinks />}
      {label.startsWith("Артикул")&&code&&<DiscussionLinks path={"/sku-list?taskProduct="+encodeURIComponent(code)}/>}
      {link && <LinkedTask link={link} onClose={() => setLink(undefined)} />}
    </>
  );
}
