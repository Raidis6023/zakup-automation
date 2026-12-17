"use client";
import { useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import type { createClient } from "@/lib/supabase/client";
import { MessageText } from "./Emoji";
import { messengerChanged } from "./notifications";
import { bucket, createMessageRequestId, uploadAttachment } from "./attachment";
import s from "./messenger.module.css";
import { ChatIcon, type Glyph } from "./ChatIcon";
import { reactions, type Point } from "./chatInteractions";
import type { Reaction } from "./MessageActions";
export type Client = ReturnType<typeof createClient>;
export type ChatInfo = {
  id: string;
  title: string;
  resume?: number;
  avatar_path?: string | null;
  group_avatar?: string | null;
  member_count?: number;
  is_group: boolean;
  kind: string;
  folder?: string;
  archived?: boolean;
  manual?: boolean;
  order_ref?: string;
  owner?: boolean;
  moderator?: boolean;
  online?: boolean;
  state?: string;
  note?: string;
  last_seen?: string;
  mention?: boolean;
  mentions_only?: boolean;
  silence_until?: string;
  muted?: boolean;
  pin?: { id: number; text: string };
  unread: number;
};
export type Extra = {
  edited?: string;
  removed?: string;
  root?: number;
  replies?: number;
  unread_replies?: number;
  decision?: boolean;
  resolved?: boolean;
  pinned?: boolean;
  saved?: boolean;
  album?: string;
  listened?: boolean;
};
type Item = Extra & {
  id: number;
  sender_id: string | null;
  sender_name: string;
  body: string;
  file_name: string | null;
  file_path?: string | null;
  file_as_document?: boolean;
  sticker?: string | null;
  created_at: string;
  fresh?: boolean;
};
export type Hit = Item & { chat_id: string; tag?: string };
export type Person = {
  avatar?: string | null;
  reactions?: string[];
  id: string;
  name: string;
  online: boolean;
  state?: string;
  note?: string;
  typing: boolean;
  recording: boolean;
  admin: boolean;
  owner: boolean;
  read: number;
  delivered: number;
  joined: number;
  at?: string;
  last_seen?: string;
};
type Close = { close: () => void };
type Props = Close & { client: Client };
type Fields = Record<string, unknown>;
export function signal() {
  window.dispatchEvent(new Event(messengerChanged));
}
export async function hub<T = unknown>(
  client: Client,
  op: string,
  args: Fields = {},
  signal?: AbortSignal,
): Promise<T> {
  const query = client.rpc("workspace_messenger_hub", { p_op: op, p_args: args });
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw error;
  return data as T;
}
const stamp = (t: string) =>
  new Date(t).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const states: Record<string, string> = {
  online: "В сети",
  away: "Отошёл",
  busy: "Не беспокоить",
  vacation: "В отпуске",
  remote: "Удалённо",
  offline: "Невидимый",
};
export const kinds: Record<string, string> = {
  group: "Группа",
  project: "Проект",
  department: "Отдел",
  channel: "Канал",
  order: "Заказ",
};
export function status(p?: Pick<Person, "state" | "online" | "note" | "last_seen">) {
  if (!p) return "Личный чат";
  if (!p.online) return p.last_seen ? "Последний визит · " + stamp(p.last_seen) : "Не в сети";
  return [states[p.state || "online"], p.note].filter(Boolean).join(" · ");
}
export function Modal({
  title,
  children,
  close,
  wide = false,
}: Close & { title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={s.hub}
      data-wide={wide}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section>
        <header>
          <strong>{title}</strong>
          <button type="button" aria-label="Закрыть" onClick={close}>
            ×
          </button>
        </header>
        {children}
      </section>
    </dialog>
  );
}
function useAction(close: () => void) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function run(work: () => Promise<unknown>, end = true) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      signal();
      if (end) close();
    } catch {
      setError("Не удалось выполнить действие. Проверьте права и подключение.");
    } finally {
      setBusy(false);
    }
  }
  return {
    run,
    busy,
    notice: error ? (
      <div role="alert" className={s.error}>
        {error}
      </div>
    ) : busy ? (
      <small role="status">Сохраняем…</small>
    ) : null,
  };
}
export function usePeople(client: Client, chat: string, id?: number) {
  const [people, set] = useState<Person[]>([]);
  useEffect(() => {
    const abort = new AbortController();
    let busy = false;
    async function load() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const list = await hub<Person[]>(client, "people", { chat, id }, abort.signal);
        if (!abort.signal.aborted) set(list);
      } catch {
      } finally {
        busy = false;
      }
    }
    void load();
    const timer = setInterval(load, id ? 12000 : 4000);
    window.addEventListener("focus", load);
    window.addEventListener(messengerChanged, load);
    return () => {
      abort.abort();
      clearInterval(timer);
      window.removeEventListener("focus", load);
      window.removeEventListener(messengerChanged, load);
    };
  }, [client, chat, id]);
  return people;
}
export function ChatOptions({
  client,
  chat: c,
  close,
  folders,
}: Props & { chat: ChatInfo; folders: string[] }) {
  const [now] = useState(Date.now);
  const [folder, setFolder] = useState(c.folder || ""),
    [kind, setKind] = useState(c.kind),
    [order, setOrder] = useState(c.order_ref || "");
  const { run, notice, busy } = useAction(close);
  const people = usePeople(client, c.id);
  const apply = (op: string, value?: string, extra?: Fields) =>
    run(() => hub(client, op, { chat: c.id, value, ...extra }));
  return (
    <Modal title={c.title} close={close}>
      {notice}
      <div className={s.tools}>
        <button disabled={busy} onClick={() => apply(c.manual || c.unread ? "read" : "unseen")}>
          {c.manual || c.unread ? "Отметить прочитанным" : "Отметить непрочитанным"}
        </button>
        <button disabled={busy} onClick={() => apply("archive")}>
          {c.archived ? "Вернуть из архива" : "В архив"}
        </button>
      </div>
      <label>
        Папка
        <input
          maxLength={40}
          list="chat-folders"
          placeholder="Название папки или пусто"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
      </label>
      <datalist id="chat-folders">
        {folders.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </datalist>
      <button disabled={busy} onClick={() => apply("folder", folder)}>
        Сохранить папку
      </button>
      <label>
        Уведомления{" "}
        {c.silence_until && Date.parse(c.silence_until) > now ? " · пауза до " + stamp(c.silence_until) : ""}
        <select
          value={
            c.muted
              ? "off"
              : c.mentions_only
                ? "mentions"
                : c.silence_until && Date.parse(c.silence_until) > now
                  ? "paused"
                  : "all"
          }
          onChange={(e) => apply("alerts", e.target.value)}
        >
          <option value="all">Все сообщения</option>
          <option disabled value="paused">
            Приостановлены
          </option>
          <option value="mentions">Только упоминания</option>
          <option value="hour">Пауза на час</option>
          <option value="day">Пауза на сутки</option>
          <option value="off">Выключены</option>
        </select>
      </label>
      {c.is_group && c.owner && (
        <>
          <label>
            Тип чата
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(kinds).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {kind === "order" && (
            <input
              aria-label="Номер заказа"
              placeholder="Номер заказа"
              value={order}
              maxLength={80}
              onChange={(e) => setOrder(e.target.value)}
            />
          )}
          {kind === "channel" && <small>Публиковать смогут только владелец и модераторы.</small>}
          <button disabled={busy} onClick={() => apply("kind", kind, { order })}>
            Применить тип чата
          </button>
        </>
      )}
      {c.is_group && !c.owner && (
        <button
          onClick={() => {
            if (confirm("Выйти из этой группы?")) void apply("leave");
          }}
        >
          Покинуть группу
        </button>
      )}
      <strong>Участники · {people.length}</strong>
      {people.map((p) => (
        <div key={p.id} className={s.tools}>
          <div>
            {p.name} {p.owner ? "· владелец" : p.admin ? "· модератор" : ""}
            <small>{status(p)}</small>
          </div>
          {c.owner && !p.owner && c.is_group && (
            <button disabled={busy} onClick={() => apply("role", "", { user: p.id })}>
              {p.admin ? "Снять роль" : "Назначить модератором"}
            </button>
          )}
        </div>
      ))}
    </Modal>
  );
}
const filters: Record<string, string> = {
  "": "Сообщения",
  media: "Медиа",
  files: "Файлы",
  links: "Ссылки",
  voice: "Голосовые",
  saved: "Избранное",
  pins: "Закреплённые",
  mentions: "Упоминания",
  threads: "Мои обсуждения",
};
function range(day: string, next = false) {
  if (!day) return;
  const d = new Date(day + "T00:00:00");
  if (next) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
export function MediaThumb({ client, item }: { client: Client; item: Hit }) {
  const [url, setUrl] = useState("");
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !item.file_path || !/\.(webp|gif|jpe?g|avif|png)$/i.test(item.file_name || "")) return;
    const path = item.file_path;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void client.storage
        .from(bucket)
        .createSignedUrl(path, 240)
        .then(({ data }) => {
          if (active && data) setUrl(data.signedUrl);
        });
    });
    observer.observe(el);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [client, item]);
  return (
    <span
      ref={ref}
      className={s.thumb}
      style={url ? { backgroundImage: "url(" + JSON.stringify(url) + ")" } : undefined}
    >
      {url ? "" : /\.(mov|mp4)$/i.test(item.file_name || "") ? "▶" : "…"}
    </span>
  );
}
export function SearchPanel({
  client,
  chats,
  chat,
  close,
  open,
  initial = "",
  query = "",
  people = [],
}: Props & {
  chats: ChatInfo[];
  chat?: string;
  open: (chat: string, id: number) => void;
  initial?: string;
  query?: string;
  people?: Person[];
}) {
  const [q, Q] = useState(query),
    [kind, K] = useState(initial),
    [user, U] = useState(""),
    [from, F] = useState(""),
    [to, T] = useState(""),
    [scope, S] = useState(chat || "");
  const [items, set] = useState<Hit[]>([]),
    [loading, L] = useState(true),
    [error, E] = useState(false),
    [more, M] = useState(false);
  const [users, usersSet] = useState<{ id: string; name: string }[]>(people);
  useEffect(() => {
    if (chat) return;
    void Promise.resolve(client.rpc("workspace_chat_directory")).then(({ data }) => {
      if (data) usersSet(data);
    });
  }, [chat, client]);
  const args = JSON.stringify({
    chat: scope || undefined,
    q,
    kind,
    user: user || undefined,
    from: range(from),
    to: range(to, true),
  });
  const [cursor, C] = useState<{ args: string; id: number } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      const id = cursor?.args === args ? cursor.id : undefined;
      L(true);
      E(false);
      try {
        const hits = await hub<Hit[]>(client, "search", { ...JSON.parse(args), id }, abort.signal);
        if (abort.signal.aborted) return;
        set((prev) => (id ? [...prev, ...hits] : hits));
        M(hits.length === 60);
      } catch {
        if (!abort.signal.aborted) E(true);
      } finally {
        if (!abort.signal.aborted) L(false);
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [args, cursor, client]);
  function reset() {
    C(null);
    L(true);
    set([]);
  }
  return (
    <Modal wide title={chat ? "Поиск в чате" : "Поиск по переписке"} close={close}>
      <input
        autoFocus
        type="search"
        placeholder="Сообщение, файл или метка"
        aria-label="Текст поиска"
        value={q}
        onChange={(e) => {
          reset();
          Q(e.target.value);
        }}
      />
      <div className={s.tools}>
        <select
          aria-label="Тип результата"
          value={kind}
          onChange={(e) => {
            reset();
            K(e.target.value);
          }}
        >
          {Object.entries(filters).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {!chat && (
          <select
            aria-label="Чат"
            value={scope}
            onChange={(e) => {
              reset();
              S(e.target.value);
            }}
          >
            <option value="">Все чаты</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Автор"
          value={user}
          onChange={(e) => {
            reset();
            U(e.target.value);
          }}
        >
          <option value="">Все авторы</option>
          {users.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label>
          С
          <input
            type="date"
            value={from}
            onChange={(e) => {
              reset();
              F(e.target.value);
            }}
          />
        </label>
        <label>
          По
          <input
            type="date"
            value={to}
            onChange={(e) => {
              reset();
              T(e.target.value);
            }}
          />
        </label>
      </div>
      <div className={s.results} data-grid={kind === "media"}>
        {items.map((m) => (
          <button
            className={s.hit}
            key={m.id}
            onClick={() => {
              close();
              open(m.chat_id, m.id);
            }}
          >
            {kind === "media" && <MediaThumb client={client} item={m} />}
            <small>
              {!chat && chats.find((c) => c.id === m.chat_id)?.title} · {m.sender_name} ·{" "}
              {stamp(m.created_at)} {m.tag && " · #" + m.tag}
            </small>
            <span>
              {m.decision ? "✓ Решение · " : m.resolved ? "Закрыто · " : ""}
              {m.body || m.file_name || "Стикер"}
            </span>
          </button>
        ))}
      </div>
      {loading ? (
        <small role="status">Ищем…</small>
      ) : error ? (
        <p role="alert">Не удалось выполнить поиск.</p>
      ) : !items.length ? (
        <small>Совпадений нет</small>
      ) : (
        more && <button onClick={() => C({ args, id: items.at(-1)!.id })}>Показать ещё</button>
      )}
    </Modal>
  );
}
export function ThreadPanel({
  client,
  chat,
  id,
  close,
  jump,
  reply,
}: Props & { chat: string; id: number; jump: (id: number) => void; reply: (item: Item) => void }) {
  type Result = { messages: Item[]; closed: boolean; manage: boolean; following: boolean };
  const [data, set] = useState<Result>(),
    [error, E] = useState(false);
  const { run, notice } = useAction(close);
  useEffect(() => {
    let active = true;
    let n = 0;
    async function load() {
      if (document.hidden) return;
      const seq = ++n;
      try {
        const d = await hub<Result>(client, "thread", { chat, id });
        if (active && seq === n) {
          set(d);
          E(false);
        }
      } catch {
        if (active) E(true);
      }
    }
    void load();
    const timer = setInterval(load, 15000);
    window.addEventListener(messengerChanged, load);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener(messengerChanged, load);
    };
  }, [client, chat, id]);
  const act = (op: string, mid = id, value?: string) =>
    run(() => hub(client, op, { chat, id: mid, value }), false);
  return (
    <Modal title={data?.closed ? "Обсуждение закрыто" : "Обсуждение"} close={close} wide>
      {notice}
      {error && <p role="alert">Не удалось открыть обсуждение.</p>}
      {data && (
        <>
          <div className={s.tools}>
            <button onClick={() => act("follow", id, data.following ? "off" : "on")}>
              {data.following ? "Отписаться" : "Подписаться"}
            </button>
            {data.manage && (
              <button onClick={() => act("resolve")}>
                {data.closed ? "Возобновить" : "Закрыть обсуждение"}
              </button>
            )}
          </div>
          {data.messages.map((m) => (
            <section key={m.id} className={s.threadPost}>
              <small>
                {m.sender_name} · {stamp(m.created_at)} {m.fresh && " · Новое"} {m.decision && " · ✓ Решение"}
              </small>
              <MessageText text={m.body || m.file_name || "Стикер"} large={null} />
              <div className={s.tools}>
                <button onClick={() => jump(m.id)}>К сообщению</button>
                {!data.closed && m.body !== "Сообщение удалено" && (
                  <button onClick={() => reply(m)}>Ответить</button>
                )}
                {data.manage && (
                  <button onClick={() => act("decision", m.id)}>
                    {m.decision ? "Снять отметку" : "Отметить решением"}
                  </button>
                )}
              </div>
            </section>
          ))}
        </>
      )}
    </Modal>
  );
}
function future() {
  const t = new Date(Date.now() + 3600000);
  return new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function MenuRow({
  icon,
  children,
  action,
  danger = false,
}: {
  icon: Glyph;
  children: ReactNode;
  action: () => void;
  danger?: boolean;
}) {
  return (
    <button type="button" data-danger={danger} onClick={action}>
      <ChatIcon name={icon} />
      {children}
    </button>
  );
}
function MessageMenu({ point, children, close }: Close & { point: Point; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    function position() {
      const w = el.offsetWidth,
        h = el.offsetHeight;
      const x = point.x + w > window.innerWidth - 8 ? point.x - w : point.x;
      const y = point.y + h > window.innerHeight - 8 ? point.y - h : point.y;
      el.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + "px";
      el.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + "px";
    }
    el.showModal();
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      el.close();
    };
  }, [point]);
  return (
    <dialog
      ref={ref}
      aria-label="Действия с сообщением"
      className={s.context}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
        );
        e.preventDefault();
        buttons[
          (buttons.indexOf(document.activeElement as HTMLButtonElement) +
            (e.key === "ArrowDown" ? 1 : -1) +
            buttons.length) %
            buttons.length
        ]?.focus();
      }}
    >
      <div>{children}</div>
    </dialog>
  );
}
export function MessageOptions({
  point,
  quick,
  chooseQuick,
  react,
  currentReactions,
  download,
  select,
  unread,
  readOnly,
  client,
  message: m,
  chat: c,
  close,
  chats,
  own,
  changed,
  reply,
  task,
  thread,
}: Props & {
  message: Item;
  point: Point;
  quick: string;
  chooseQuick: (emoji: string) => void;
  react: (emoji: string) => void;
  currentReactions: Reaction[];
  download: () => void;
  select: () => void;
  unread: () => void;
  readOnly: boolean;
  chat: ChatInfo;
  chats: ChatInfo[];
  own: boolean;
  changed: (update: Partial<Extra> & { body?: string }) => void;
  reply: () => void;
  task: () => void;
  thread: () => void;
}) {
  const { run, notice, busy } = useAction(close);
  const [now] = useState(Date.now);
  const [mode, set] = useState(""),
    [value, V] = useState(m.body),
    [tag, T] = useState(""),
    [due, D] = useState(future),
    [dest, A] = useState("");
  const [expanded, expand] = useState(false);
  const [reason, setReason] = useState("");
  const [versions, H] = useState<{ body: string; changed: string }[]>([]);
  const people = usePeople(client, c.id, m.id);
  const args = { id: m.id, chat: c.id };
  const act = (op: string, fields: Fields = {}, patch: Partial<Extra> & { body?: string } = {}) =>
    run(async () => {
      await hub(client, op, { ...args, ...fields });
      changed(patch);
    });
  const link = () => location.origin + "/messenger?chat=" + c.id + "&message=" + m.id;
  async function forward() {
    const request = createMessageRequestId(!!m.file_as_document);
    if (m.file_path && m.file_name) {
      const { data, error } = await client.storage.from(bucket).download(m.file_path);
      if (!data || error) throw error;
      const {
        data: { user },
      } = await client.auth.getUser();
      if (!user) throw Error();
      await uploadAttachment(
        client,
        dest + "/" + user.id + "/" + request,
        new File([data], m.file_name),
        () => {},
      );
    }
    await hub(client, "send", {
      chat: dest,
      request,
      value: m.sticker
        ? ""
        : m.body.length + m.sender_name.length + 16 > 4000
          ? m.body
          : "Переслано · " + m.sender_name + "\n" + m.body,
      filename: m.file_name,
      sticker: m.sticker,
    });
  }
  if (!mode)
    return (
      <MessageMenu point={point} close={close}>
        <div className={s.reactionBar} role="group" aria-label="Реакции">
          {reactions.slice(0, expanded ? reactions.length : 7).map(([emoji, label]) => (
            <button
              key={emoji}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={currentReactions.some((r) => r.emoji === emoji && r.mine)}
              onClick={() => {
                react(emoji);
                close();
              }}
            >
              {emoji}
            </button>
          ))}
          <button aria-label="Все реакции" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            <ChatIcon name="down" />
          </button>
        </div>
        <div className={s.menuRows}>
          {notice}
          {!readOnly && (
            <MenuRow icon="reply" action={reply}>
              Ответить
            </MenuRow>
          )}
          <MenuRow icon="forward" action={() => set("forward")}>
            Переслать
          </MenuRow>
          <MenuRow
            icon="unread"
            action={() =>
              run(async () => {
                await hub(client, "unread_from", args);
                unread();
              })
            }
          >
            Отметить непрочитанным
          </MenuRow>
          {m.body && (
            <MenuRow icon="copy" action={() => run(() => navigator.clipboard.writeText(m.body))}>
              Скопировать текст
            </MenuRow>
          )}
          <MenuRow icon="link" action={() => run(() => navigator.clipboard.writeText(link()))}>
            Скопировать ссылку
          </MenuRow>
          {m.file_path && (
            <MenuRow
              icon="download"
              action={() => {
                close();
                download();
              }}
            >
              Скачать
            </MenuRow>
          )}
          <MenuRow icon="check" action={select}>
            Выбрать
          </MenuRow>
          <hr />
          <MenuRow
            icon="saved"
            action={() => (m.saved ? act("save", { value: "off" }, { saved: false }) : set("save"))}
          >
            {m.saved ? "Убрать из избранного" : "В избранное"}
          </MenuRow>
          {(!c.is_group || c.owner || c.moderator) && (
            <MenuRow icon="pin" action={() => act("pin", {}, { pinned: !m.pinned })}>
              {m.pinned ? "Открепить" : "Закрепить"}
            </MenuRow>
          )}
          <MenuRow icon="threads" action={thread}>
            Обсудить
          </MenuRow>
          <MenuRow icon="task" action={task}>
            Создать задачу
          </MenuRow>
          <MenuRow icon="clock" action={() => set("remind")}>
            Напомнить
          </MenuRow>
          <MenuRow icon="smile" action={() => set("quick")}>
            Двойной щелчок <span>{quick || "Выкл."}</span>
          </MenuRow>
          {people.some((p) => p.reactions?.length) && (
            <MenuRow icon="smile" action={() => set("reactors")}>
              Кто отреагировал
            </MenuRow>
          )}
          {own && (
            <>
              <MenuRow icon="check" action={() => set("read")}>
                Кто прочитал
              </MenuRow>
              {!m.sticker && (
                <MenuRow icon="notes" action={() => set("edit")}>
                  Изменить
                </MenuRow>
              )}
              {m.edited && (
                <MenuRow
                  icon="clock"
                  action={() =>
                    run(async () => {
                      H(await hub(client, "versions", args));
                      set("versions");
                    }, false)
                  }
                >
                  История правок
                </MenuRow>
              )}
            </>
          )}
          <hr />
          {own ? (
            <MenuRow icon="trash" danger action={() => set("delete")}>
              Удалить
            </MenuRow>
          ) : (
            <MenuRow icon="report" danger action={() => set("report")}>
              Пожаловаться
            </MenuRow>
          )}
        </div>
      </MessageMenu>
    );
  return (
    <Modal
      title={mode === "quick" ? "Реакция по двойному щелчку" : m.sender_name + " · " + stamp(m.created_at)}
      close={close}
    >
      <button type="button" onClick={() => set("")}>
        ← К действиям
      </button>
      {notice}
      {mode !== "quick" && <div className={s.excerpt}>{m.body || m.file_name || "Стикер"}</div>}
      {mode === "reactors" &&
        people
          .filter((p) => p.reactions?.length)
          .map((p) => (
            <div key={p.id}>
              {p.name} · {p.reactions!.join(" ")}
            </div>
          ))}
      {mode === "quick" && (
        <div className={s.quickChoices}>
          {[...reactions, ["", "Без реакции"]].map(([emoji, label]) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={quick === emoji}
              title={label}
              aria-label={label}
              onClick={() => {
                chooseQuick(emoji);
                close();
              }}
            >
              {emoji || label}
            </button>
          ))}
        </div>
      )}
      {mode === "report" && (
        <>
          <p>
            Администраторы получат ваше имя, номер сообщения и причину жалобы. Текст переписки останется в
            чате.
          </p>
          <textarea
            aria-label="Причина жалобы"
            placeholder="Что произошло?"
            maxLength={400}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button disabled={!reason.trim() || busy} onClick={() => act("report", { value: reason })}>
            Отправить жалобу
          </button>
        </>
      )}
      {mode === "edit" && (
        <>
          <textarea
            rows={5}
            aria-label="Текст сообщения"
            maxLength={4000}
            value={value}
            onChange={(e) => V(e.target.value)}
          />
          <button
            disabled={busy || !value.trim()}
            onClick={() => act("edit", { value }, { body: value.trim(), edited: new Date().toISOString() })}
          >
            Сохранить изменения
          </button>
        </>
      )}
      {mode === "read" &&
        people
          .filter((p) => p.id !== m.sender_id && p.joined < m.id)
          .map((p) => (
            <div key={p.id}>
              {p.name}
              <small>
                {p.at
                  ? "Прочитано · " + stamp(p.at)
                  : p.read >= m.id
                    ? "Прочитано"
                    : p.delivered >= m.id
                      ? "Доставлено"
                      : "Отправлено"}
              </small>
            </div>
          ))}
      {mode === "versions" &&
        versions.map((v) => (
          <div key={v.changed}>
            <small>До {stamp(v.changed)}</small>
            {v.body}
          </div>
        ))}
      {mode === "delete" && (
        <>
          <p>Сообщение и история правок исчезнут у всех участников.</p>
          <button
            disabled={busy}
            onClick={() =>
              act("delete", {}, { removed: new Date().toISOString(), body: "Сообщение удалено" })
            }
          >
            Удалить для всех
          </button>
        </>
      )}
      {mode === "forward" && (
        <>
          <select aria-label="Кому переслать" value={dest} onChange={(e) => A(e.target.value)}>
            <option value="">Выберите чат</option>
            {chats.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
          <button disabled={busy || !dest} onClick={() => run(forward)}>
            Переслать в выбранный чат
          </button>
        </>
      )}
      {mode === "save" && (
        <>
          <input
            placeholder="Метка, например «Закупки»"
            maxLength={50}
            value={tag}
            onChange={(e) => T(e.target.value)}
          />
          <button disabled={busy} onClick={() => act("save", { value: "on", tag }, { saved: true })}>
            Сохранить в избранное
          </button>
        </>
      )}
      {mode === "remind" && (
        <>
          <label>
            Напомнить в ПАНДЕ
            <input type="datetime-local" value={due} onChange={(e) => D(e.target.value)} />
          </label>
          <button
            disabled={busy || !due || Date.parse(due) <= now}
            onClick={() => act("remind", { due: new Date(due).toISOString() })}
          >
            Установить напоминание
          </button>
        </>
      )}
    </Modal>
  );
}
export function Schedule({
  client,
  chat,
  body,
  close,
  done,
}: Props & { chat: string; body: string; done: () => void }) {
  const [now] = useState(Date.now);
  const [due, D] = useState(future);
  const { run, busy, notice } = useAction(close);
  return (
    <Modal title="Отложенная отправка" close={close}>
      <div className={s.excerpt}>{body}</div>
      <label>
        Дата и время на этом устройстве
        <input type="datetime-local" value={due} onChange={(e) => D(e.target.value)} />
      </label>
      {notice}
      <button
        disabled={busy || !due || Date.parse(due) <= now}
        onClick={() =>
          run(async () => {
            await hub(client, "schedule", {
              chat,
              value: body,
              due: new Date(due).toISOString(),
              request: crypto.randomUUID(),
            });
            done();
          })
        }
      >
        Запланировать
      </button>
    </Modal>
  );
}
export function Notebook({ client, chats, close }: Props & { chats: ChatInfo[] }) {
  type Entry = { request: string; chat?: string; due?: string; body: string; created: string; tag?: string };
  const [items, set] = useState<Entry[]>([]),
    [value, V] = useState(""),
    [tag, T] = useState(""),
    [q, Q] = useState("");
  const { run, notice, busy } = useAction(close);
  const load = () => hub<Entry[]>(client, "queue").then(set);
  const [failed, F] = useState(false);
  useEffect(() => {
    void hub<Entry[]>(client, "queue")
      .then(set)
      .catch(() => F(true));
  }, [client]);
  return (
    <Modal title="Личные заметки и отложенные" close={close}>
      <textarea
        maxLength={4000}
        rows={3}
        placeholder="Новая заметка для себя"
        value={value}
        onChange={(e) => V(e.target.value)}
      />
      <div className={s.tools}>
        <input placeholder="Метка" maxLength={50} value={tag} onChange={(e) => T(e.target.value)} />
        <button
          disabled={busy || !value.trim()}
          onClick={() =>
            run(async () => {
              await hub(client, "note", { value, tag, request: crypto.randomUUID() });
              V("");
              T("");
              await load();
            }, false)
          }
        >
          Записать
        </button>
      </div>
      {notice}
      {failed && <small>Не удалось открыть заметки</small>}
      <input type="search" placeholder="Найти в записях" value={q} onChange={(e) => Q(e.target.value)} />
      {items
        .filter((e) => (e.body + " " + (e.tag || "")).toLowerCase().includes(q.toLowerCase()))
        .map((e) => (
          <section key={e.request} className={s.threadPost}>
            <small>
              {e.chat
                ? (chats.find((c) => c.id === e.chat)?.title || "Чат") +
                  " · " +
                  (e.due ? stamp(e.due) : "Не отправлено")
                : stamp(e.created)}{" "}
              {e.tag && "#" + e.tag}
            </small>
            <MessageText text={e.body} large={null} />
            <button
              disabled={busy}
              onClick={() => {
                if (confirm(e.chat ? "Отменить отправку?" : "Удалить заметку?"))
                  void run(async () => {
                    await hub(client, "unqueue", { request: e.request });
                    await load();
                  }, false);
              }}
            >
              {e.chat ? "Отменить отправку" : "Удалить"}
            </button>
          </section>
        ))}
    </Modal>
  );
}
export const defaults = { quick: "👍", width: 376 };
export type Preferences = typeof defaults;
