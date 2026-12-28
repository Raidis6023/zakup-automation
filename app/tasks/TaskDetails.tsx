"use client";
import { useState, useEffect, useRef } from "react";
import { createClient } from "../../lib/supabase/client";
import { Sheet, TaskComposer } from "./TaskComposer";
import { taskContext } from "./taskContext";
import { useConfirmAction } from "../ui/ConfirmAction";
import {
  type Context,
  type Task,
  type Activity,
  type Op,
  active,
  api,
  assignee,
  attach,
  bucket,
  departments,
  errorText,
  inDept,
  levels,
  moves,
  operations,
  performer,
  stage,
  stages,
  stamp,
} from "./crm";

export function TaskDetails({
  ctx,
  t,
  onClose,
  refresh,
  initialReturn = false,
}: {
  ctx: Context;
  t: Task;
  onClose: () => void;
  refresh: () => void;
  initialReturn?: boolean;
}) {
  const confirmAction = useConfirmAction();
  const [editing, setEditing] = useState(false),
    [section, select] = useState("Комментарии");
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [text, setText] = useState("");
  const [returning, setReturning] = useState(initialReturn),
    [reason, setReason] = useState("");
  const [mentions, setMentions] = useState<string[]>([]),
    [events, setEvents] = useState<Activity[]>([]);
  const [reload, update] = useState(0),
    [step, setStep] = useState("");
  const comment = useRef<HTMLTextAreaElement>(null);
  const old = taskContext(t.comment),
    source = t.related_path || old.source;
  const owner = t.created_by === ctx.user_id,
    canCheck = active(t) && (owner || performer(t, ctx) || t.helpers.includes(ctx.user_id));
  const people = ctx.members.filter(
    (m) => m.id === t.created_by || inDept(m.department, t.target_department),
  );
  const names = (ids: string[]) =>
    ctx.members
      .filter((m) => ids.includes(m.id))
      .map((m) => m.name)
      .join(", ");
  const watching = t.followers.includes(ctx.user_id);
  useEffect(() => {
    let live = true;
    api<Activity[]>(ctx.mode, "activity", { id: t.id })
      .then((x) => {
        if (live) setEvents(x);
      })
      .catch((e) => {
        if (live) setErr(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [t.id, t.updated_at, ctx.mode, reload]);
  async function run(action: string, payload: Record<string, unknown> = {}, file?: File) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      if (file) await attach(ctx, t.id, file);
      else await api(ctx.mode, action, { id: t.id, version: t.updated_at, ...payload });
      if (action === "comment") {
        setText("");
        setMentions([]);
      }
      if (action === "return") {
        setReturning(false);
        setReason("");
      }
      if (action === "checklist") setStep("");
      if (action === "delete_completed") onClose();
      else update((n) => n + 1);
      refresh();
    } catch (e) {
      setErr(errorText(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  async function download(item: Activity) {
    if (!item.path) return;
    const { data, error } = await createClient().storage.from(bucket).download(item.path);
    if (error || !data) {
      setErr("Не удалось скачать файл");
      return;
    }
    const url = URL.createObjectURL(data),
      a = document.createElement("a");
    a.href = url;
    a.download = item.body;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const actions = Object.values(moves(t, ctx)) as Op[];
  const done = t.checklist.filter((s) => s.done).length;
  return (
    <Sheet label={"Задача №" + t.task_number} wide busy={busy} onClose={onClose}>
      <div className="crm-fields">
        <div className="crm-line">
          <span className="crm-stage" data-stage={stage(t)}>
            {stages[stage(t)]}
          </span>
          <span className="crm-priority" data-priority={t.urgency}>
            {levels[t.urgency]}
          </span>
          {!t.cancelled_at && (
            <button disabled={busy} aria-pressed={watching} onClick={() => void run("watch")}>
              {watching ? "Наблюдаю" : "Наблюдать"}
            </button>
          )}
          {owner && active(t) && <button onClick={() => setEditing(true)}>Изменить</button>}
        </div>
        <h3>{t.title}</h3>
        <dl className="crm-meta">
          {[
            ["Постановщик", t.creator_name],
            ["Исполнитель", assignee(t)],
            ["Отдел", departments[t.target_department]],
            ["Срок", stamp(t.due_at)],
            ["Создана", stamp(t.created_at)],
            ["В работе с", t.started_at && stamp(t.started_at)],
            ["Завершена", t.finished_at && stamp(t.finished_at)],
            ["Отменена", t.cancelled_at && stamp(t.cancelled_at)],
            ["Соисполнители", names(t.helpers)],
            ["Наблюдатели", names(t.followers)],
            ["Повтор", t.repeat_days ? "Через " + t.repeat_days + " дн." : ""],
            ["Напоминание", t.due_at && (t.remind_minutes ? "За " + t.remind_minutes + " мин." : "В срок")],
            ["Предложен", old.person],
          ].map(([k, v]) =>
            v ? (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ) : null,
          )}
        </dl>
        {t.description && (
          <div>
            <h4>Описание</h4>
            <p className="crm-pre">{t.description}</p>
          </div>
        )}
        {source && (
          <a className="crm-hint" href={source}>
            {t.related_label || "К сообщению"} ↗
          </a>
        )}
        {t.previous_task && <a href={"?task=" + t.previous_task}>Предыдущая задача серии ↗</a>}
        {(canCheck || t.checklist.length > 0) && (
          <div>
            <h4>
              Чек-лист · {done} из {t.checklist.length}
            </h4>
            {t.checklist.length > 0 && <progress value={done} max={t.checklist.length} />}
            {t.checklist.map((s, i) => (
              <label key={i} className="crm-check">
                <input
                  type="checkbox"
                  checked={s.done}
                  disabled={!canCheck || busy}
                  onChange={() =>
                    void run("checklist", {
                      checklist: t.checklist.map((x, j) => (i === j ? { ...x, done: !x.done } : x)),
                    })
                  }
                />
                {s.title}
              </label>
            ))}
            {canCheck && (
              <form
                className="crm-line"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (step.trim())
                    void run("checklist", {
                      checklist: [...t.checklist, { title: step.trim(), done: false }],
                    });
                }}
              >
                <input
                  placeholder="Добавить пункт"
                  aria-label="Новый пункт"
                  value={step}
                  maxLength={300}
                  onChange={(e) => setStep(e.target.value)}
                />
                <button disabled={busy || !step.trim()}>Добавить</button>
              </form>
            )}
          </div>
        )}
        <div className="crm-switch">
          {["Комментарии", "История", "Файлы"].map((k) => (
            <button key={k} aria-pressed={section === k} onClick={() => select(k)}>
              {k}
            </button>
          ))}
        </div>
        {section === "Комментарии" && old.text && <p className="crm-pre">{old.text}</p>}
        {events
          .filter((e) => section === "История" || e.kind === (section === "Файлы" ? "file" : "comment"))
          .map((e) => (
            <article key={e.id} className="crm-event">
              <small>
                {e.actor} · {stamp(e.created_at)}
              </small>
              {e.path ? (
                <button onClick={() => void download(e)}>↓ {e.body}</button>
              ) : (
                <p className="crm-pre">{e.body}</p>
              )}
            </article>
          ))}
        {!events.some(
          (e) => section === "История" || e.kind === (section === "Файлы" ? "file" : "comment"),
        ) &&
          !(section === "Комментарии" && old.text) && <small>Здесь пока нет записей</small>}
        {!t.cancelled_at && section === "Комментарии" && (
          <>
            <textarea
              rows={3}
              ref={comment}
              maxLength={4000}
              aria-label="Комментарий"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Написать комментарий…"
            />
            <div className="crm-line">
              <select
                aria-label="Упомянуть сотрудника"
                value=""
                onChange={(e) => {
                  const p = people.find((x) => x.id === e.target.value);
                  if (p) {
                    setText((x) => x + "@" + p.name + " ");
                    setMentions((old) => [...new Set([...old, p.id])]);
                    comment.current?.focus();
                  }
                }}
              >
                <option value="">@ Упомянуть</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                disabled={!text.trim() || busy}
                onClick={() =>
                  void run("comment", {
                    body: text,
                    mentions: mentions.filter((id) => text.includes("@" + names([id]))),
                  })
                }
              >
                Отправить
              </button>
            </div>
          </>
        )}
        {!t.cancelled_at && section === "Файлы" && (
          <label>
            Добавить файл до 20 МБ
            <input
              type="file"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void run("file", {}, f);
                e.target.value = "";
              }}
            />
          </label>
        )}
      </div>
      <div className="crm-sticky">
        {err && <p role="alert">{err}</p>}
        {returning && (
          <label>
            Причина возврата
            <textarea
              maxLength={4000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Что нужно доработать?"
            />
          </label>
        )}
        <footer>
          {owner && stage(t) === "completed" && (
            <button type="button" className="danger" disabled={busy} onClick={async () => {
              if (await confirmAction("Удалить задачу", `Завершённая задача №${t.task_number} «${t.title}» исчезнет у всех участников. Восстановить её через интерфейс нельзя.`)) {
                await run("delete_completed");
              }
            }}>
              Удалить задачу
            </button>
          )}
          {returning ? (
            <>
              <button onClick={() => setReturning(false)}>Назад</button>
              <button
                className="primary"
                disabled={busy || !reason.trim()}
                onClick={() => void run("return", { body: reason })}
              >
                Вернуть на доработку
              </button>
            </>
          ) : (
            actions.map((op, i) => (
              <button
                key={op}
                className={op === "cancel" ? "danger" : !i ? "primary" : ""}
                disabled={busy}
                onClick={() => (op === "return" ? setReturning(true) : void run(op))}
              >
                {operations[op]}
              </button>
            ))
          )}
        </footer>
      </div>
      {editing && (
        <TaskComposer
          ctx={ctx}
          task={t}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            refresh();
          }}
        />
      )}
    </Sheet>
  );
}
