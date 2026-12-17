"use client";
import { useState, useEffect } from "react";
import { Avatar } from "./appearance";
import { ChatIcon } from "./ChatIcon";
import {
  hub,
  Modal,
  MediaThumb,
  status,
  signal,
  type Client,
  type Hit,
  type ChatInfo,
  type Person,
} from "./Hub";
import s from "./messenger.module.css";

const categories = {
  common: "Общие чаты",
  media: "Медиа",
  files: "Файлы",
  voice: "Голосовые",
  links: "Ссылки",
  pins: "Закреплённые",
  saved: "Избранное",
};
type Tab = keyof typeof categories;
const month = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
const day = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
function Library({
  client,
  chat,
  kind,
  chats,
  open,
}: {
  client: Client;
  chat: string;
  kind: Tab;
  chats: ChatInfo[];
  open: (chat: string, id?: number) => void;
}) {
  const [common, groups] = useState<string[]>([]),
    [items, setItems] = useState<Hit[]>([]);
  const [busy, loading] = useState(true),
    [failed, fail] = useState(false),
    [more, setMore] = useState(false);
  const [cursor, setCursor] = useState<number>(),
    [attempt, retry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      if (kind === "common") {
        const ids = await hub<string[]>(client, "common", { chat }, abort.signal);
        if (!abort.signal.aborted) groups(ids);
      } else {
        const list = await hub<Hit[]>(client, "search", { chat, kind, id: cursor }, abort.signal);
        if (abort.signal.aborted) return;
        setItems((prev) => (cursor ? [...prev, ...list] : list));
        setMore(list.length === 60);
      }
    }
    void load()
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      })
      .finally(() => {
        if (!abort.signal.aborted) loading(false);
      });
    return () => abort.abort();
  }, [client, chat, kind, cursor, attempt]);
  const shared = chats.filter((c) => common.includes(c.id));
  const sections = new Map<string, Hit[]>();
  for (const item of items) {
    const key = month.format(new Date(item.created_at));
    if (!sections.has(key)) sections.set(key, []);
    sections.get(key)!.push(item);
  }
  return (
    <div className={s.library} role="tabpanel" aria-label={categories[kind]}>
      {shared.map((c) => (
        <button key={c.id} className={s.libraryRow} onClick={() => open(c.id)}>
          <Avatar client={client} path={c.avatar_path} name={c.title} symbol={c.group_avatar} />
          <strong>{c.title}</strong>
        </button>
      ))}
      {Array.from(sections, ([label, entries]) => (
        <section key={label}>
          <h3>{label}</h3>
          <div className={kind === "media" ? s.mediaGrid : s.fileList}>
            {entries.map((item) => (
              <button
                key={item.id}
                className={kind === "media" ? s.tile : s.libraryRow}
                aria-label={"Перейти к сообщению · " + (item.file_name || item.body.slice(0, 75) || "Стикер")}
                title={item.file_name || item.body || "Стикер"}
                onClick={() => open(item.chat_id, item.id)}
              >
                {kind === "media" ? (
                  <MediaThumb client={client} item={item} />
                ) : (
                  <>
                    <ChatIcon
                      name={
                        kind === "links"
                          ? "link"
                          : kind === "pins"
                            ? "pin"
                            : kind === "saved"
                              ? "saved"
                              : "download"
                      }
                    />
                    <span>
                      <strong>
                        {(kind === "links" ? item.body : item.file_name || item.body) || "Стикер"}
                      </strong>
                      <small>
                        {item.sender_name} · {day.format(new Date(item.created_at))}
                      </small>
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        </section>
      ))}
      {busy ? (
        <p role="status">Загрузка…</p>
      ) : failed ? (
        <button
          onClick={() => {
            loading(true);
            fail(false);
            retry((n) => n + 1);
          }}
        >
          Повторить загрузку
        </button>
      ) : !items.length && !shared.length ? (
        <p>Здесь пока ничего нет</p>
      ) : (
        more && (
          <button
            onClick={() => {
              loading(true);
              setCursor(items.at(-1)!.id);
            }}
          >
            Показать ещё
          </button>
        )
      )}
    </div>
  );
}
export function ChatProfile({
  chat,
  client,
  chats,
  people,
  close,
  open,
  options,
  files,
  manage,
}: {
  chat: ChatInfo;
  client: Client;
  chats: ChatInfo[];
  people: Person[];
  close: () => void;
  open: (chat: string, id?: number) => void;
  options: () => void;
  files?: () => void;
  manage?: () => void;
}) {
  const [kind, show] = useState<Tab>("media"),
    [pending, setPending] = useState(false),
    [error, setError] = useState(false);
  const [now] = useState(Date.now);
  const muted = chat.muted || !!(chat.silence_until && Date.parse(chat.silence_until) > now);
  async function toggle() {
    setPending(true);
    setError(false);
    try {
      await hub(client, "alerts", { chat: chat.id, value: muted ? "all" : "off" });
      signal();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal wide title={chat.is_group ? "Сведения о группе" : "Профиль собеседника"} close={close}>
      <div className={s.profile}>
        <Avatar name={chat.title} client={client} path={chat.avatar_path} symbol={chat.group_avatar} />
        <h2>{chat.title}</h2>
        <small>
          {chat.is_group
            ? "Участников · " + chat.member_count
            : status(people[0] ?? { ...chat, online: !!chat.online })}
        </small>
        <div className={s.profileActions}>
          <button onClick={() => open(chat.id)}>
            <ChatIcon name="chat" />
            Чат
          </button>
          <button
            onClick={toggle}
            disabled={pending}
            aria-pressed={!muted}
            title={muted ? "Включить уведомления" : "Отключить уведомления"}
          >
            <ChatIcon name={muted ? "mute" : "bell"} />
            {muted ? "Без звука" : "Звук"}
          </button>
          {manage && (
            <button onClick={manage}>
              <ChatIcon name="notes" />
              Изменить
            </button>
          )}
          <button onClick={options} aria-haspopup="dialog" title="Ещё">
            <ChatIcon name="more" />
            Ещё
          </button>
        </div>
        {error && <small role="alert">Не удалось изменить уведомления</small>}
      </div>
      <div className={s.attachments}>
        <div role="tablist" aria-label="Вложения" className={s.tabs}>
          {(Object.keys(categories) as Tab[])
            .filter((k) => !chat.is_group || k !== "common")
            .map((k) => (
              <button role="tab" key={k} aria-selected={kind === k} onClick={() => show(k)}>
                {categories[k]}
              </button>
            ))}
        </div>
        <Library key={kind} kind={kind} chats={chats} client={client} chat={chat.id} open={open} />
        {kind === "files" && files && (
          <button type="button" onClick={files}>
            Все файлы с предпросмотром →
          </button>
        )}
      </div>
    </Modal>
  );
}
