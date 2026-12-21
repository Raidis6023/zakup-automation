"use client";

import Workspace from "./Workspace";
import { markTaskClient } from "@/lib/usage/client";
import { type Context,api } from "./crm";
import { LinkedTask } from "./TaskComposer";
import TrashIcon from "@/app/ui/TrashIcon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "../../lib/supabase/client";

import { usePathname } from "next/navigation";
import { DateTimeField } from "@/app/ui/WorkspaceDateFields";
import "./tasks.css";

type Urgency = "current" | "urgent" | "critical";
type TaskStatus = "not_started" | "in_progress" | "completed";
type PersonalNote = {
  id: string; title: string; urgency: Urgency; remind_at: string | null;
  status: TaskStatus; created_at: string;
};
type Snapshot = Context & {notes: PersonalNote[]};
type Action = (name: string, payload: Record<string, unknown>) => Promise<boolean>;

const URGENCIES: { value: Urgency; label: string }[] = [
  { value: "current", label: "Текущая" },
  { value: "urgent", label: "Срочная" },
  { value: "critical", label: "Очень срочная" },
];
const STATUSES: { value: TaskStatus; label: string }[] = [
  { value: "not_started", label: "Не начато" },
  { value: "in_progress", label: "Выполняется" },
  { value: "completed", label: "Выполнено" },
];
const dayFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Krasnoyarsk", day: "2-digit", month: "2-digit", year: "numeric",
});
const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Krasnoyarsk", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function urgencyLabel(value: Urgency) {
  return URGENCIES.find(item => item.value === value)?.label ?? value;
}
function statusLabel(value: TaskStatus) {
  return STATUSES.find(item => item.value === value)?.label ?? value;
}
function localInput(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  const dd = dayFormatter.format(date).split("/");
  return dd[2] + "-" + dd[1] + "-" + dd[0] + "T" + timeFormatter.format(date);
}
function inputIso(value: string) {
  return value ? new Date(value + ":00+07:00").toISOString() : null;
}

function UrgencyCell({ value, editable, onChange }: {
  value: Urgency; editable?: boolean; onChange?: (next: Urgency) => void;
}) {
  if (!editable) return <span className={"tasks-pill tasks-urgency-" + value}>{urgencyLabel(value)}</span>;
  return <select aria-label="Срочность" className={"tasks-pill tasks-urgency-" + value}
    value={value} onChange={event => onChange?.(event.target.value as Urgency)}>
    {URGENCIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
  </select>;
}
function StatusCell({ value, editable, onChange }: {
  value: TaskStatus; editable?: boolean; onChange?: (next: TaskStatus) => void;
}) {
  if (!editable) return <span className={"tasks-pill tasks-status-" + value}>{statusLabel(value)}</span>;
  return <select aria-label="Статус" className={"tasks-pill tasks-status-" + value}
    value={value} onChange={event => onChange?.(event.target.value as TaskStatus)}>
    {STATUSES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
  </select>;
}


function useEditableValue<T extends string>(saved: T) {
  const [previous, setPrevious] = useState(saved);
  const [value, setValue] = useState(saved);
  if (previous !== saved) {
    setPrevious(saved);
    setValue(saved);
  }
  return [value, setValue] as const;
}

function NotesRow({ note, now, busy, onAction }: {
  note: PersonalNote; now: number; busy: boolean; onAction: Action;
}) {
  const [title, setTitle] = useEditableValue<string>(note.title);
  const due = note.remind_at && note.status !== "completed" && new Date(note.remind_at).getTime() <= now;
  return <tr className={due ? "tasks-note-due" : ""}>
    <td><div className="tasks-note-title">
      <input className="tasks-inline-input" value={title} disabled={busy} maxLength={500}
        aria-label="Заметка" onChange={e => setTitle(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onBlur={() => { if (title.trim() && title.trim() !== note.title) {
          void onAction("note_update", { id: note.id, title: title.trim() });
        } }} />

    </div></td>
    <td><UrgencyCell value={note.urgency} editable={!busy} onChange={value =>
      void onAction("note_update", { id: note.id, urgency: value })} /></td>
    <td><div className="tasks-note-date">
      <DateTimeField className="tasks-note-date-input" aria-label="Когда напомнить (Красноярск)"
        disabled={busy} value={localInput(note.remind_at)}
        onChange={e => void onAction("note_update", {
          id: note.id, remind_at: inputIso(e.target.value),
        })} />
      {due && <span className="tasks-overdue">Время напоминания наступило</span>}
    </div></td>
    <td><StatusCell value={note.status} editable={!busy}
      onChange={value => void onAction("note_update", { id: note.id, status: value })} /></td>
    <td className="tasks-actions-cell">
      <button className="tasks-delete-task" type="button" aria-label="Удалить заметку" disabled={busy}
        onClick={() => void onAction("note_delete", { id: note.id })}>
        <TrashIcon />
      </button>
    </td>
  </tr>;
}

export default function TasksBoard() {
  const adminMode = (usePathname() ?? "").startsWith("/admin");
  const supabase = useMemo(() => createClient(), []);
  const [data, setData] = useState<Snapshot | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newNote, setNewNote] = useState("");
  const [newNoteUrgency, setNewNoteUrgency] = useState<Urgency>("current");
  const [newNoteDate, setNewNoteDate] = useState("");

  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const req=++latest.current;
    const result=await api<Snapshot>(adminMode?"admin":"work","snapshot");
    if (req!==latest.current) return;
    setNow(Date.now());
    setData(result);
  },[adminMode]);

  useEffect(() => {
    let active = true;

    const channel = supabase
      .channel(`workspace-task-board-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "workspace_task_events",
        },
        () => {
          void refresh().catch(err => {
            if (active) setError(err instanceof Error ? err.message : "Не удалось обновить задачи");
          });
        }
      )
      .subscribe();

    function handleTasksUpdated() {
      void refresh().catch(err => {
        if (active) setError(err instanceof Error ? err.message : "Не удалось обновить задачи");
      });
    }

    window.addEventListener("workspace-tasks-updated", handleTasksUpdated);
    window.addEventListener("focus", handleTasksUpdated);
    void Promise.resolve().then(() => active ? refresh() : undefined).catch(err => {
      if (active) setError(err instanceof Error ? err.message : "Не удалось получить задачи");
    }).finally(() => { if (active) setLoading(false); });

    return () => {
      active = false;
      window.removeEventListener("workspace-tasks-updated", handleTasksUpdated);
      window.removeEventListener("focus", handleTasksUpdated);
      void supabase.removeChannel(channel);
    };
  }, [refresh, supabase]);

  const onAction = useCallback<Action>(async (name, payload) => {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const request = supabase.rpc("workspace_task_action_v2", {
        p_mode: adminMode ? "admin" : "work", p_action: name, p_payload: payload,
      });
      const completed=markTaskClient(request, name);
      const { error: actionError } = await request;
      if (actionError) throw actionError;
      completed?.();
      await refresh();
      if ([
        "create",
        "take",
        "finish",
        "edit",
        "note_add",
        "note_update",
        "note_delete",
        "delete",
        "cancel",
        "comment",
      ].includes(name)) {
        window.dispatchEvent(new CustomEvent("workspace-tasks-updated"));
      }
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить изменения");
      await refresh().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, refresh, supabase, adminMode]);

  async function submitNote() {
    if (!newNote.trim() || busy) return;
    if (await onAction("note_add", {
      title: newNote.trim(), urgency: newNoteUrgency, remind_at: inputIso(newNoteDate),
    })) { setNewNote(""); setNewNoteDate(""); setNewNoteUrgency("current"); }
  }

  return <div className="tasks-board">
    {error && <div className="tasks-error" role="alert">{error}
      <button type="button" onClick={() => setError("")} aria-label="Закрыть ошибку">×</button>
    </div>}
    {loading && <div className="tasks-loading">Загружаем задачи…</div>}
    {data && <Workspace key={data.user_id+data.mode} ctx={data} refresh={()=>window.dispatchEvent(new Event("workspace-tasks-updated"))} noteCount={data.notes.length} notes={<section className="tasks-table-frame" aria-label="Заметки">
      <div className="tasks-table-scroll">
        <table className="tasks-table tasks-notes-table">
          <colgroup>
            <col style={{ width: "40%" }} />
            <col style={{ width: "16%" }} />
            <col style={{ width: "24%" }} />
            <col style={{ width: "10%" }} />
            <col style={{ width: "10%" }} />
          </colgroup>
          <thead><tr><th>Заметка</th><th>Срочность</th><th>Когда напомнить</th><th>Статус</th><th>Действие</th></tr></thead>
          <tbody>
            <tr className="tasks-draft-row">
              <td><div className="tasks-note-title">
                <input className="tasks-inline-input" maxLength={500} value={newNote} disabled={busy}
                  placeholder="Новая заметка" aria-label="Новая заметка"
                  onChange={e => setNewNote(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") void submitNote(); }} />
              </div></td>
              <td><UrgencyCell value={newNoteUrgency} editable={!busy} onChange={setNewNoteUrgency} /></td>
              <td><div className="tasks-note-date">
                <DateTimeField className="tasks-note-date-input"
                  aria-label="Дата и время новой заметки (Красноярск)" value={newNoteDate}
                  disabled={busy} onChange={e => setNewNoteDate(e.target.value)} />
              </div></td>
              <td><StatusCell value="not_started" /></td>
              <td className="tasks-actions-cell">
                <button type="button" className="tasks-action-button" disabled={busy || !newNote.trim()}
                  onClick={() => void submitNote()}>Добавить</button>
              </td>
            </tr>
            {data.notes.map(note => <NotesRow now={now} key={note.id} note={note} busy={busy} onAction={onAction} />)}
            {data.notes.length === 0 && <tr><td colSpan={5} className="tasks-empty">
              Здесь будут ваши личные заметки. Их не видят другие сотрудники.
            </td></tr>}
          </tbody>
        </table>
      </div>
    </section>}/>}
  </div>;
}

type Source = { chat:string;message:number;order?:string };
export function MessageTask({source,onClose}:{source:Source;onClose:()=>void}){
 return <LinkedTask link={{path:"/messenger?chat="+source.chat+"&message="+source.message,label:"Сообщение в чате",title:source.order?"Заказ №"+source.order+" — ":""}} onClose={onClose}/>
}
