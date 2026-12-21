"use client";

import { DateField, DateTimeField } from "@/app/ui/WorkspaceDateFields";

import { useConfirmAction } from "@/app/ui/ConfirmAction";
import { createContext, useContext, useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import type { createClient } from "@/lib/supabase/client";
import { MessageText } from "./Emoji";
import { messengerChanged } from "./notifications";
import { bucket, createMessageRequestId } from "./attachment";
import { Avatar } from "./appearance";
import s from "./messenger.module.css";
import { ChatIcon, type Glyph } from "./ChatIcon";
import { reactions, type Point } from "./chatInteractions";
import { allReactions, recentReactions, ReactionArt, type Reaction } from "./MessageActions";
export type Client = ReturnType<typeof createClient>;
export type ChatInfo = {
  id: string;
  title: string;
  resume?: number;
  peer?: string;
  avatar_path?: string | null;
  group_avatar?: string | null;
  member_count?: number;
  is_group: boolean;
  kind: string;
  folder?: string;
  archived?: boolean;
  manual?: boolean;
  order_ref?: string;
  pinned_at?: string | null;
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
  receipt?:"sent"|"delivered"|"read";
};
export type Extra = {
  forwarded?:string;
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
const filters: Record<string, string> = {
  "": "Сообщения",
  media: "Медиа",
  files: "Файлы",
  links: "Ссылки",
  voice: "Голосовые",
  saved: "Избранное",
  pins: "Закреплённые",
  mentions: "Упоминания",
  threads: "Ответы с цитатой",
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
export type SearchReturn = {
  chat?:string; q:string; kind:string; from:string; to:string; user:string; scope:string;
  hit:number; count:number; destination:string;
};
export const SearchNavigation = createContext<((search:SearchReturn)=>void)|null>(null);

export function SearchPanel({
  client,
  chats,
  chat,
  close,
  open,
  initial = "",
  query = "",
  people = [],
  restore,
}: Props & {
  chats: ChatInfo[];
  chat?: string;
  open: (chat: string, id: number) => void;
  initial?: string;
  query?: string;
  people?: Person[];
  restore?:SearchReturn;
}) {
  const navigate=useContext(SearchNavigation);
  const restoreOnce=useRef(restore);
  const [q, Q] = useState(restore?.q??query),
    [kind, K] = useState(restore?.kind??initial),
    [user, U] = useState(restore?.user??""),
    [from, F] = useState(restore?.from??""),
    [to, T] = useState(restore?.to??""),
    [scope, S] = useState(restore?.scope??chat??"");
  const [items, set] = useState<Hit[]>([]),
    [loading, L] = useState(true),
    [error, E] = useState(false),
    [more, M] = useState(false);
  const [users, usersSet] = useState<{ id: string; name: string }[]>(people);
  useEffect(() => {
    if(chat && people.length)return;
    const abort=new AbortController();
    if(chat){
      void hub<Person[]>(client,"people",{chat},abort.signal).then(data=>{
        if(!abort.signal.aborted)usersSet(data);
      }).catch(()=>{});
    } else {
      void Promise.resolve(client.rpc("workspace_chat_directory")).then(({ data }) => {
        if(data&&!abort.signal.aborted)usersSet(data);
      });
    }
    return ()=>abort.abort();
  }, [chat, client, people.length]);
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
        const anchor=restoreOnce.current;
        let page = await hub<Hit[]>(client, "search", { ...JSON.parse(args), id }, abort.signal);
        const hits = [...page];
        while(anchor && page.length===60 && hits.length<anchor.count && !hits.some(x=>x.id===anchor.hit)) {
          page=await hub<Hit[]>(client,"search",{...JSON.parse(args),id:page[59].id},abort.signal);
          hits.push(...page);
        }
        if (abort.signal.aborted) return;
        set((prev) => (id ? [...prev, ...hits] : hits));
        M(page.length === 60);
        if(anchor){
          restoreOnce.current=undefined;
          requestAnimationFrame(()=>{
            if(!abort.signal.aborted)document.querySelector<HTMLButtonElement>(`dialog[open] [data-hit="${anchor.hit}"]`)?.focus();
          });
        }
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
    restoreOnce.current=undefined;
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
          <DateField localTime aria-label="С даты"
            value={from}
            onChange={(e) => {
              reset();
              F(e.target.value);
            }}
          />
        </label>
        <label>
          По
          <DateField localTime aria-label="По дату"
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
            data-hit={m.id}
            onClick={() => {
              close();
              if(navigate)navigate({chat,q,kind,from,to,user,scope,hit:m.id,count:items.length,destination:m.chat_id});
              else open(m.chat_id,m.id);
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
    <Modal title={data?.closed ? "Ответы с цитатой · закрыто" : "Ответы в чате"} close={close} wide>
      {notice}
      {error && <p role="alert">Не удалось загрузить ответы.</p>}
      {data && (
        <>
          <div className={s.tools}>
            <button onClick={() => act("follow", id, data.following ? "off" : "on")}>
              {data.following ? "Отписаться" : "Подписаться"}
            </button>
            {data.manage && (
              <button onClick={() => act("resolve")}>
                {data.closed ? "Возобновить" : "Закрыть цепочку"}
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
                  <button onClick={() => reply(m)}>Ответить в чате</button>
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
export function MenuRow({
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
export function MessageMenu({ point, children, close, label }: Close & { point: Point; children: ReactNode; label?: string }) {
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
      aria-label={label ?? "Действия с сообщением"}
      data-compact={!!label}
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
  user,
  quick,
  chooseQuick,
  react,
  currentReactions,
  download,
  select,
  hide,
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
  user: string;
  quick: string;
  chooseQuick: (emoji: string) => void;
  react: (emoji: string) => void;
  currentReactions: Reaction[];
  download: () => void;
  select: () => void;
  hide: () => void;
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
  const [mode, set] = useState(""),
    [value, V] = useState(m.body);
  const [expanded, expand] = useState(false);
  const [recent] = useState(()=>recentReactions(user));
  const [versions, H] = useState<{ body: string; changed: string }[]>([]);
  const people = usePeople(client, c.id, m.id);
  const args = { id: m.id, chat: c.id };
  const act = (op: string, fields: Fields = {}, patch: Partial<Extra> & { body?: string } = {}) =>
    run(async () => {
      await hub(client, op, { ...args, ...fields });
      changed(patch);
    });
  if(mode==="forward")return <ForwardPanel client={client} source={c.id} items={[m]} user={user} chats={chats} close={close}/>;
  if (!mode)
    return (
      <MessageMenu point={point} close={close}>
        <div className={s.reactionBar} role="group" aria-label="Реакции">
          {reactions.slice(0, 7).map(([emoji, label]) => (
            <button
              key={emoji}
              type="button"
              aria-label={label}
              aria-pressed={currentReactions.some((r) => r.emoji === emoji && r.mine)}
              onClick={() => {
                react(emoji);
                close();
              }}
            >
              <ReactionArt emoji={emoji} />
            </button>
          ))}
          <button aria-label={expanded?"Назад к действиям":"Все реакции"} aria-expanded={expanded} onClick={() => expand(!expanded)}>
            <ChatIcon name="down" />
          </button>
        </div>
        {expanded && <div className={s.reactionGrid}>
          {([["Недавние", recent], ["Все эмодзи ПАНДЫ", allReactions]] as const).map(([title, list]) =>
            list.length > 0 && <section key={title}>
              <small>{title}</small>
              {list.map(([emoji,label])=><button key={emoji} type="button" aria-label={label}
                aria-pressed={currentReactions.some(r=>r.mine && r.emoji===emoji)}
                onClick={()=>{react(emoji);close()}}><ReactionArt emoji={emoji}/></button>)}
            </section>)}
        </div>}
        {!expanded&&<div className={s.menuRows}>
          {notice}
          {!readOnly && (
            <MenuRow icon="reply" action={reply}>
              Ответить
            </MenuRow>
          )}
          <MenuRow icon="forward" action={() => set("forward")}>
            Переслать
          </MenuRow>
          {m.body && (
            <MenuRow icon="copy" action={() => run(() => navigator.clipboard.writeText(m.body))}>
              Скопировать текст
            </MenuRow>
          )}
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
          {(!c.is_group || c.owner || c.moderator) && (
            <MenuRow icon="pin" action={() => act("pin", {}, { pinned: !m.pinned })}>
              {m.pinned ? "Открепить" : "Закрепить"}
            </MenuRow>
          )}
          {c.is_group && <MenuRow icon="threads" action={thread}>
            Обсудить
          </MenuRow>}
          <MenuRow icon="task" action={task}>
            Создать задачу
          </MenuRow>
          <MenuRow icon="smile" action={() => set("quick")}>
            Двойной щелчок <span>{quick ? <ReactionArt emoji={quick} /> : "Выкл."}</span>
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
          <MenuRow icon="trash" danger action={() => set("delete")}>
            Удалить
          </MenuRow>
        </div>}
      </MessageMenu>
    );
  return (
    <Modal
      title={mode === "delete" ? "Удалить сообщение?" : mode === "quick" ? "Реакция по двойному щелчку" : m.sender_name + " · " + stamp(m.created_at)}
      close={close}
    >
      <button type="button" onClick={() => set("")}>
        ← К действиям
      </button>
      {notice}
      {mode !== "quick" && <div className={s.excerpt}>{m.body || m.file_name || "Стикер"}</div>}
      {mode === "reactors" && currentReactions.map(({emoji,count})=>(
        <div key={emoji} className={s.tools}><ReactionArt emoji={emoji}/> <b>{count}</b>
          {people.filter(p=>p.reactions?.includes(emoji)).map(p=>p.name).join(", ")}
        </div>
      ))}
      {mode === "quick" && (
        <div className={s.quickChoices}>
          {[...allReactions, ["", "Без реакции"]].map(([emoji, label]) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={quick === emoji}
              aria-label={label}
              onClick={() => {
                chooseQuick(emoji);
                close();
              }}
            >
              {emoji ? <ReactionArt emoji={emoji} /> : label}
            </button>
          ))}
        </div>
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
        <div className={s.deleteOptions}>
          <button type="button" disabled={busy} onClick={() => run(async () => {
            await hub(client, "hide", args);
            hide();
          })}>Удалить у меня</button>
          <small>Сообщение останется у других участников.</small>
          <button type="button" disabled={!own || busy} aria-describedby="delete-scope"
            onClick={() => act("delete", {}, { removed: new Date().toISOString(), body: "Сообщение удалено" })}>
            Удалить у всех
          </button>
          <small id="delete-scope">{own ? "Текст, вложения и история правок исчезнут из чата у всех." : "Удалить сообщение у всех может только автор."}</small>
        </div>
      )}
    </Modal>
  );
}
export function Schedule({
  client,
  chat,
  body,
  close,
  done, mentions,
}: Props & { chat: string; body: string; mentions?:unknown; done: () => void }) {
  const [now,updateNow]=useState(Date.now);
  const [request]=useState(()=>crypto.randomUUID());
  useEffect(()=>{const timer=setInterval(()=>updateNow(Date.now()),1000);return ()=>clearInterval(timer)},[]);
  const [due, D] = useState(future);
  const { run, busy, notice } = useAction(close);
  return (
    <Modal title="Отложенная отправка" close={close}>
      <div className={s.excerpt}>{body}</div>
      <div className={s.scheduleTime}>
        Дата и время · {Intl.DateTimeFormat().resolvedOptions().timeZone}
        <DateTimeField localTime aria-label="Время отправки" value={due} onChange={(e) => D(e.target.value)} />
      </div>
      {notice}
      <button
        disabled={busy || !due || Date.parse(due) <= now}
        onClick={() =>
          run(async () => {
            if(!(Date.parse(due)>Date.now()))throw new Error("Выберите будущее время");
              await hub(client, "schedule", {
              chat,
              value: body,
              due: new Date(due).toISOString(),
              request, mentions,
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

export function notificationLabel(chat:ChatInfo,now=Date.now()){
  if(chat.muted)return "Без звука";
  if(chat.silence_until&&Date.parse(chat.silence_until)>now)return "Без звука до "+stamp(chat.silence_until);
  return chat.mentions_only?"Только упоминания":"Все сообщения";
}

export function ForwardPanel({items,source,client,chats,user,close,done}:Props&{
  source:string;items:Item[];chats:ChatInfo[];user:string;done?:()=>void
}){
  const [dest,choose]=useState(""),[term,filter]=useState(""),[sent,count]=useState(0);
  const {run,busy,notice}=useAction(close);
  const batch=useRef(new Map<string,string>());
  const target=chats.find(c=>c.id===dest);
  async function send(){
    if(!target||!items.length)return;
    let n=0;
    for(const item of [...items].sort((a,b)=>a.id-b.id)){
      const key=dest+":"+item.id;
      const request=batch.current.get(key)??createMessageRequestId(!!item.file_as_document);
      batch.current.set(key,request);
      if(item.file_path){
        // Storage performs a server-side copy under the signed-in user's policies.
        const storage=client.storage.from(bucket),path=dest+"/"+user+"/"+request;
        const {error}=await storage.copy(item.file_path,path);
        if(error && !("status" in error && Number(error.status)===409) &&
          !("statusCode" in error && Number(error.statusCode)===409))throw error;
      }
      await hub(client,"forward",{source,id:item.id,chat:dest,request});
      count(++n);
    }
    done?.();
  }
  return <Modal title={"Переслать · "+items.length} close={()=>{if(!busy)close()}}>
    <input type="search" aria-label="Найти получателя" placeholder="Найти чат или заказ" value={term} disabled={busy||sent>0} onChange={e=>filter(e.target.value)}/>
    <div className={s.recipientList}>{chats.filter(c=>[c.title,c.order_ref].join(" ").toLowerCase().includes(term.trim().toLowerCase())).map(c=>
      <button type="button" disabled={busy||sent>0} key={c.id} aria-pressed={c.id===dest} onClick={()=>choose(c.id)}>
        <Avatar client={client} name={c.title} path={c.avatar_path} symbol={c.group_avatar}/>
        <span>{c.title}<small>{c.is_group?"Группа · "+c.member_count:"Личный чат"} {c.order_ref}</small></span>
      </button>)}</div>
    {target&&<p>Получатель · <b>{target.title}</b></p>}
    {notice}{sent>0&&<small>Переслано {sent} из {items.length}</small>}
    <button type="button" disabled={!target||busy||!items.length} onClick={()=>void run(send)}>Переслать в выбранный чат</button>
  </Modal>
}

type Entry={request:string;chat?:string;due?:string;body:string};
export function ScheduledList({client,chat,version}:{client:Client;chat:string;version:number}){
  const ask = useConfirmAction();
  const [items,set]=useState<Entry[]>([]),[open,show]=useState(false),[failed,fail]=useState(false);
  const [dates,change]=useState<Record<string,string>>({});
  const {busy,run,notice}=useAction(()=>{});
  useEffect(()=>{
    const abort=new AbortController();
    const load=async()=>{
      if(document.hidden)return;
      try{
        const entries=await hub<Entry[]>(client,'queue',{chat},abort.signal);
        if(!abort.signal.aborted){set(entries.filter(e=>e.chat===chat));fail(false)}
      }catch{if(!abort.signal.aborted)fail(true)}
    };
    void load();
    const id=setInterval(load,30000);
    window.addEventListener('focus',load);
    return ()=>{abort.abort();clearInterval(id);window.removeEventListener('focus',load)};
  },[client,chat,version,open]);
  function update(item:Entry,date?:string){
    void run(async()=>{
      if(!date&&!await ask("Отменить отправку", "Отменить отправку этого сообщения?"))return;
      const due=date?new Date(date).toISOString():undefined;
      await hub(client,date?"reschedule":"unqueue",{chat,request:item.request,due});
      set(prev=>prev.flatMap(e=>e.request!==item.request?[e]:due?[{...e,due}]:[]));
    },false)
  }
  return <>
    {(items.length>0||failed)&&<button className={s.pinnedStrip} type="button" onClick={()=>show(true)}>{failed?"Проверить отложенные сообщения":"Запланировано · "+items.length}</button>}
    {open&&<Modal title="Запланированные сообщения" close={()=>show(false)}>
      {notice}
      <small>Местное время · {Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
      {failed?<p role="alert">Не удалось обновить список</p>:!items.length&&<p>Нет запланированных сообщений</p>}
      {items.map(e=><section key={e.request} className={s.scheduled}>
        <strong>{e.due?new Date(e.due).toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"long"}):"Отправка приостановлена"}</strong>
        <p>{e.body}</p>
        <DateTimeField localTime aria-label="Новое местное время" value={dates[e.request]||""} onChange={a=>change({...dates,[e.request]:a.target.value})}/>
        <button disabled={busy||!(Date.parse(dates[e.request])>Date.now())} onClick={()=>update(e,dates[e.request])}>Изменить время</button>
        <button disabled={busy} onClick={()=>update(e)}>Отменить отправку</button>
      </section>)}
    </Modal>}
  </>
}
export function Notebook({ client, chats, close }: Props & { chats: ChatInfo[] }) {
  const ask = useConfirmAction();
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
              onClick={async () => {
                if (await ask(e.chat ? "Отменить отправку" : "Удалить заметку",
                  e.chat ? "Сообщение не будет отправлено." : "Восстановить эту заметку будет нельзя."))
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
