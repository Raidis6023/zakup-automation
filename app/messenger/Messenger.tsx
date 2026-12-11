"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";
import { Avatar, Expressions, Sticker, type StickerId } from "./appearance";
import { attachmentLimit, bucket, uploadAttachment } from "./attachment";
import { ChatAttachment, LocalAttachment } from "./AttachmentPreview";
import GroupSettings from "./GroupSettings";
import { MessengerDesktopToggle, messengerChanged, messengerViewed } from "./notifications";
import styles from "./messenger.module.css";

type Chat = {
  id: string;
  title: string;
  is_group: boolean;
  member_count: number;
  preview: string | null;
  last_at: string | null;
  unread: number;
  avatar_path?: string | null;
  muted?: boolean;
};

type Person = { id: string; name: string };
type Message = {
  id: number;
  sender_id: string | null;
  sender_name: string;
  body: string;
  file_name: string | null;
  file_path: string | null;
  created_at: string;
  request_id?: string;
  sticker?: StickerId | null;
  avatar_path?: string | null;
};
type Outgoing = { request: string; body: string; file: File | null; sticker: StickerId | null };
type Reader = { last_read: number; joined_after: number };
type Thread = { messages: Message[]; readers: Reader[] };
type Snapshot = { user_id: string; chats: Chat[] };
type Client = ReturnType<typeof createClient>;

const pageSize = 50;
const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" });
const glyphs = {
  search: "M20 20l-4.3-4.3M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z",
  add: "M12 5v14M5 12h14",
  back: "m14 6-6 6 6 6",
  chat: "M17 7V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2m3-7h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2v3l-4-3h-5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z",
  attach: "M20.5 11.5l-8.3 8.3a5 5 0 0 1-7.1-7.1l9.1-9.1a3.3 3.3 0 0 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
  expressions: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-13.2 2a4.7 4.7 0 0 0 8.4 0M9 9h.01M15 9h.01",
  send: "m3 4 18 8-18 8 4-8-4-8Zm4 8h14",
  file: "M6 3h8l4 4v14H6zm8 0v5h4M9 13h6m-6 4h6",
};

function Icon({ name }: { name: keyof typeof glyphs }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={glyphs[name]} /></svg>;
}

function Delivery({ read }: { read: number }) {
  const title = read ? "Прочитано · " + read : "Не прочитано";
  return <span className={styles.delivery} data-read={Boolean(read)} aria-label={title} title={title} role="img">
    <svg viewBox="0 0 24 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3 8 4 4L17 2" />
      {read > 0 && <path d="m11 12 2.5 2.5L23 5" />}
    </svg>
  </span>;
}

function NewChat({ client, onClose, onCreated }: {
  client: Client; onClose: () => void; onCreated: (id: string) => void;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [filter, setFilter] = useState("");
  const [group, setGroup] = useState(false);
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    void client.rpc("workspace_chat_directory").then(result => {
      if (!active) return;
      if (result.error) setError("Не удалось загрузить список сотрудников.");
      else setPeople(result.data as Person[]);
    });
    return () => { active = false; };
  }, [client]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !selected.length || (group && !title.trim())) return;
    setPending(true);
    setError("");
    request.current ??= crypto.randomUUID();
    const result = await client.rpc("workspace_chat_create", {
      p_members: selected, p_title: group ? title.trim() : null, p_request: request.current,
    });
    if (result.error) {
      setError("Не удалось создать чат. Проверьте участников и повторите.");
      setPending(false);
    } else onCreated(result.data as string);
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="messenger-new-chat-title" onCancel={event => {
      event.preventDefault();
      if (!pending) onClose();
    }}>
      <form onSubmit={submit}>
        <h2 id="messenger-new-chat-title">Новый чат</h2>
        <fieldset disabled={pending}>
          <div className={styles.filters}>
            <button type="button" aria-pressed={!group} onClick={() => { setGroup(false); setSelected([]); request.current = null; }}>Личный</button>
            <button type="button" aria-pressed={group} onClick={() => { setGroup(true); setSelected([]); request.current = null; }}>Групповой</button>
          </div>
          {group && <input aria-label="Название группы" placeholder="Название группы" value={title} maxLength={100} onChange={event => { setTitle(event.target.value); request.current = null; }} />}
          <input aria-label="Поиск сотрудников" placeholder="Найти сотрудника" value={filter} onChange={event => setFilter(event.target.value)} />
          <div className={styles.people}>
            {people?.filter(person => person.name.toLowerCase().includes(filter.trim().toLowerCase())).map(person => (
              <label key={person.id}>
                <input type={group ? "checkbox" : "radio"} name="participants" checked={selected.includes(person.id)} onChange={event => {
                  const checked = event.target.checked;
                  request.current = null;
                  setSelected(current => group
                    ? checked ? [...current, person.id] : current.filter(id => id !== person.id)
                    : [person.id]);
                }} />
                <Avatar name={person.name} />{person.name}
              </label>
            ))}
            {!people && !error && <p>Загружаем сотрудников…</p>}
            {people?.length === 0 && <p>Нет доступных сотрудников.</p>}
          </div>
        </fieldset>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <button type="button" onClick={onClose} disabled={pending}>Отмена</button>
          <button className={styles.primary} disabled={pending || !selected.length || selected.length > 49 || (group && !title.trim())}>Открыть чат</button>
        </div>
      </form>
    </dialog>
  );
}

function Conversation({ chat, userId, client, onBack, onChanged }: {
  chat: Chat; userId: string; client: Client; onBack: () => void; onChanged: () => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [readers, setReaders] = useState<Reader[]>([]);
  const [outgoing, setOutgoing] = useState<Outgoing | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [expressions, setExpressions] = useState(false);
  const [groupSettings, setGroupSettings] = useState(false);
  const [changingMute, setChangingMute] = useState(false);
  const [files, setFiles] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [oldestReached, setOldestReached] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [actionError, setActionError] = useState("");
  const [body, setBody] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [downloading, setDownloading] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const alreadyUploaded = useRef<string | null>(null);
  const scrolledToEnd = useRef(true);
  const lastRead = useRef(0);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent(messengerViewed, { detail: files ? null : chat.id }));
    return () => { window.dispatchEvent(new CustomEvent(messengerViewed, { detail: null })); };
  }, [chat.id, files]);

  const history = useCallback(async (before: number | null, signal?: AbortSignal) => {
    const query = client.rpc("workspace_chat_thread", { p_chat: chat.id, p_before: before, p_files: files });
    return await (signal ? query.abortSignal(signal) : query);
  }, [chat.id, client, files]);

  useEffect(() => {
    const abort = new AbortController();
    let busy = false;
    let pending = false;
    const queueRefresh = () => { void refresh(true); };
    async function refresh(retryWhenBusy = false) {
      if (abort.signal.aborted || document.hidden) return;
      if (busy) { pending ||= retryWhenBusy; return; }
      busy = true;
      try {
        const result = await history(null, abort.signal);
        if (abort.signal.aborted) return;
        setLoaded(true);
        if (result.error) {
          setHistoryError("Не удалось загрузить историю. Повторяем подключение…");
          return;
        }
        setHistoryError("");
        const thread = result.data as Thread;
        setReaders(thread.readers);
        const ordered = thread.messages.toReversed();
        setMessages(previous => {
          if (!ordered.length) return previous;
          const older = previous.length && previous[previous.length - 1].id >= ordered[0].id
            ? previous.filter(message => message.id < ordered[0].id) : [];
          const newest = ordered[ordered.length - 1].id;
          return [...older, ...ordered, ...previous.filter(message => message.id > newest)];
        });
        const newest = ordered.at(-1)?.id;
        if (!files && newest && newest > lastRead.current && scrolledToEnd.current && document.hasFocus()) {
          const marked = await client.rpc("workspace_chat_mark_read", { p_chat: chat.id, p_message: newest }).abortSignal(abort.signal);
          if (!marked.error && !abort.signal.aborted) lastRead.current = Math.max(lastRead.current, newest);
        }
      } finally {
        busy = false;
        if (pending) { pending = false; queueRefresh(); }
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    window.addEventListener(messengerChanged, queueRefresh);
    window.addEventListener("focus", queueRefresh);
    document.addEventListener("visibilitychange", queueRefresh);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      window.removeEventListener(messengerChanged, queueRefresh);
      window.removeEventListener("focus", queueRefresh);
      document.removeEventListener("visibilitychange", queueRefresh);
    };
  }, [chat.id, client, files, history]);

  const newest = messages.at(-1)?.id;
  useLayoutEffect(() => {
    if (list.current && scrolledToEnd.current && !files) list.current.scrollTop = list.current.scrollHeight;
  }, [newest, files, outgoing?.request, body, file]);

  function selectPanel(showFiles: boolean) {
    if (files === showFiles) return;
    setMessages([]);
    setLoaded(false);
    setOldestReached(false);
    setLoadingOlder(false);
    scrolledToEnd.current = true;
    setFiles(showFiles);
  }

  async function older() {
    if (!messages.length || loadingOlder) return;
    const element = list.current;
    const first = element?.querySelector<HTMLElement>("[data-message]");
    setLoadingOlder(true);
    const result = await history(messages[0].id);
    setLoadingOlder(false);
    if (result.error) {
      setActionError("Не удалось загрузить предыдущие сообщения.");
      return;
    }
    const ordered = (result.data as Thread).messages.toReversed();
    setOldestReached(ordered.length < pageSize);
    setMessages(current => [...ordered.filter(message => message.id < (current[0]?.id ?? 0)), ...current]);
    requestAnimationFrame(() => first?.scrollIntoView({ block: "nearest" }));
  }

  async function deliver(message: Outgoing) {
    setSending(true);
    setActionError("");
    setProgress(message.file ? 0 : null);
    try {
      if (message.file && alreadyUploaded.current !== message.request) {
        const path = chat.id + "/" + userId + "/" + message.request;
        await uploadAttachment(client, path, message.file, setProgress);
        alreadyUploaded.current = message.request;
      }
      const result = await client.rpc("workspace_chat_send_message", {
        p_chat: chat.id, p_request: message.request, p_body: message.body,
        p_file_name: message.file?.name ?? null, p_sticker: message.sticker,
      });
      if (result.error || !result.data) throw result.error;
      const accepted = result.data as Message;
      setMessages(previous => previous.some(item => item.id === accepted.id)
        ? previous : [...previous, accepted].sort((a, b) => a.id - b.id));
      alreadyUploaded.current = null;
      setOutgoing(null);
      onChanged();
    } catch (error) {
      const reason = typeof error === "object" && error && "message" in error ? String(error.message) : "";
      setActionError(/too large|maximum.*size|exceeded.*size|413/i.test(reason)
        ? "Хранилище отклонило файл по размеру. Проверьте серверный лимит."
        : "Не удалось отправить сообщение. Попробуйте ещё раз.");
    } finally {
      setSending(false);
      setProgress(null);
    }
  }

  function send(sticker: StickerId | null = null) {
    if (outgoing || (!sticker && !body.trim() && !file)) return;
    const message = {
      request: crypto.randomUUID(), sticker,
      body: sticker ? "" : body.trim(), file: sticker ? null : file,
    };
    scrolledToEnd.current = true;
    setOutgoing(message);
    setExpressions(false);
    if (!sticker) { setBody(""); setFile(null); }
    void deliver(message);
  }

  async function mute() {
    setChangingMute(true);
    const result = await client.rpc("workspace_chat_set_mute", { p_chat: chat.id, p_muted: !chat.muted });
    if (result.error) setActionError("Не удалось изменить оповещения чата.");
    else onChanged();
    setChangingMute(false);
  }

  function insertEmoji(emoji: string) {
    const field = textarea.current;
    const start = field?.selectionStart ?? body.length;
    const end = field?.selectionEnd ?? start;
    if (body.length - (end - start) + emoji.length > 4000) return;
    setBody(body.slice(0, start) + emoji + body.slice(end));
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(start + emoji.length, start + emoji.length); });
  }

  async function download(message: Message) {
    if (!message.file_path || !message.file_name || downloading !== null) return;
    setDownloading(message.id);
    setActionError("");
    try {
      const result = await client.storage.from(bucket).createSignedUrl(message.file_path, 120, { download: message.file_name });
      if (result.error) throw result.error;
      const link = document.createElement("a");
      link.href = result.data.signedUrl;
      link.download = message.file_name;
      link.click();
    } catch {
      setActionError("Не удалось скачать файл.");
    } finally {
      setDownloading(null);
    }
  }

  return (
    <section className={styles.conversation} aria-label={chat.title}>
      <header className={styles.chatHeader}>
        <button type="button" className={styles.back} onClick={onBack} aria-label="К списку чатов"><Icon name="back" /></button>
        <Avatar name={chat.title} path={chat.avatar_path} client={client} />
        <div className={styles.chatTitle}>
          <h2>{chat.title}</h2>
          <span>{chat.is_group ? "Участников · " + chat.member_count : "Личный чат"}</span>
        </div>
        <div className={styles.filters} aria-label="Разделы чата">
          <button type="button" aria-pressed={!files} onClick={() => selectPanel(false)} disabled={loadingOlder || sending}>Чат</button>
          <button type="button" aria-pressed={files} onClick={() => selectPanel(true)} disabled={loadingOlder || sending}>Файлы</button>
          <button type="button" title={chat.muted ? "Включить оповещения" : "Выключить оповещения"}
            aria-label={chat.muted ? "Включить оповещения" : "Выключить оповещения"} aria-pressed={!!chat.muted} disabled={changingMute} onClick={() => void mute()}>{chat.muted ? "🔕" : "🔔"}</button>
          {chat.is_group && <button type="button" title="Настройки группы" aria-label="Настройки группы" onClick={() => setGroupSettings(true)}>⚙</button>}
        </div>
      </header>
      <div className={styles.history} ref={list} onScroll={event => {
        const element = event.currentTarget;
        const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        if (files || atEnd === scrolledToEnd.current) return;
        scrolledToEnd.current = atEnd;
        window.dispatchEvent(new CustomEvent(messengerViewed, { detail: atEnd ? chat.id : null }));
        if (atEnd) onChanged();
      }}>
        <div className={styles.thread}>
          {!oldestReached && messages.length >= pageSize && <button className={styles.older} onClick={() => void older()} disabled={loadingOlder}>{loadingOlder ? "Загрузка…" : files ? "Предыдущие файлы" : "Предыдущие сообщения"}</button>}
          {historyError && <p className={styles.notice} role="status">{historyError}</p>}
          {!historyError && !messages.length && <p className={styles.notice}>{!loaded ? "Загрузка…" : files ? "В этом чате пока нет файлов." : "Начните переписку."}</p>}
          {messages.map((message, index) => {
            const own = message.sender_id === userId;
            const stamp = date.format(new Date(message.created_at));
            const previous = messages[index - 1];
            return (
              <div key={message.id} data-message>
                {(!previous || stamp !== date.format(new Date(previous.created_at))) && <div className={styles.date}><span>{stamp}</span></div>}
                <div className={own ? styles.ownRow : styles.incomingRow}>
                {!own && chat.is_group && <Avatar name={message.sender_name} path={message.avatar_path} client={client} />}
                <article className={own ? styles.ownMessage : styles.message}>
                  {!own && <strong>{message.sender_name}</strong>}
                  {!files && (message.sticker ? <Sticker id={message.sticker} /> : message.body && <p>{message.body}</p>)}
                  {message.file_name && message.file_path && <ChatAttachment key={message.file_path} fileName={message.file_name}
                    path={message.file_path} client={client} inline={!files} icon={<Icon name="file" />}
                    downloading={downloading === message.id} disabled={downloading !== null} onDownload={() => void download(message)} />}
                  <footer className={styles.messageStatus}>
                    <time dateTime={message.created_at}>{time.format(new Date(message.created_at))}</time>
                    {own && <Delivery read={readers.filter(reader => reader.last_read >= message.id && reader.joined_after < message.id).length} />}
                  </footer>
                </article>
                </div>
              </div>
            );
          })}
          {!files && outgoing && !messages.some(message => message.request_id === outgoing.request) && (
            <article className={styles.ownMessage} data-pending>
              {outgoing.sticker ? <Sticker id={outgoing.sticker} /> : outgoing.body && <p>{outgoing.body}</p>}
              {outgoing.file && <LocalAttachment file={outgoing.file} icon={<Icon name="file" />} />}
              <footer className={styles.messageStatus}>
                {sending ? <span role="status">{progress === null ? "Отправляем…" : progress < 100 ? "Загрузка " + progress + "%" : "Отправляем…"}</span> : <>
                  <span>Не отправлено</span>
                  <button type="button" onClick={() => void deliver(outgoing)}>Повторить</button>
                  <button type="button" onClick={() => { setOutgoing(null); setActionError(""); }}>Убрать</button>
                </>}
              </footer>
            </article>
          )}
        </div>
      </div>
      {actionError && <p className={styles.error} role="alert">{actionError}</p>}
      {groupSettings && <GroupSettings client={client} chatId={chat.id} initialTitle={chat.title} onClose={() => setGroupSettings(false)} onSaved={onChanged} />}
      {!files && <form className={styles.composer} onSubmit={event => { event.preventDefault(); send(); }}>
        {expressions && <Expressions onEmoji={insertEmoji} onSticker={send} close={() => setExpressions(false)} canSend={!outgoing} />}
        {file && <LocalAttachment file={file} icon={<Icon name="file" />} compact onRemove={() => setFile(null)} />}
        <div className={styles.composerRow} data-file-drop-zone="Прикрепить файл к текущему сообщению">
          <input type="file" ref={input} hidden disabled={sending} onChange={event => {
            const value = event.target.files?.[0];
            event.target.value = "";
            if (!value) return;
            if (value.size > attachmentLimit || value.name.length > 255) {
              setActionError("Размер файла должен быть до 200 МБ, имя — до 255 символов.");
              return;
            }
            setActionError("");
            setFile(value);
          }} />
          <button type="button" className={styles.iconButton} aria-label="Прикрепить файл" onClick={() => input.current?.click()} disabled={sending}><Icon name="attach" /></button>
          <button type="button" className={styles.iconButton} aria-label="Эмодзи и стикеры" aria-expanded={expressions} onClick={() => setExpressions(open => !open)}><Icon name="expressions" /></button>
          <div className={styles.editor} data-text={body}><textarea ref={textarea} aria-label="Сообщение" placeholder="Написать сообщение" rows={1} maxLength={4000} value={body}
            onChange={event => setBody(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }} /></div>
          <button type="submit" className={styles.send} aria-label={sending ? "Отправляем" : "Отправить"} disabled={!!outgoing || (!body.trim() && !file)}><Icon name="send" /></button>
        </div>
      </form>}
    </section>
  );
}

export default function Messenger() {
  const [client, setClient] = useState<Client | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const selected = useSearchParams().get("chat");
  function setSelected(chat: string | null) {
    const url = new URL(window.location.href);
    if (chat) url.searchParams.set("chat", chat);
    else url.searchParams.delete("chat");
    window.history.replaceState(null, "", url);
  }
  const [search, setSearch] = useState("");
  const [unread, setUnread] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const refresh = useRef<() => void>(() => {});
  const onChanged = useCallback(() => window.dispatchEvent(new Event(messengerChanged)), []);

  useEffect(() => {
    const abort = new AbortController();
    let supabase: Client | undefined;
    let busy = false;
    let pending = false;
    const onEvent = () => { void load(true); };
    async function load(retryWhenBusy = false) {
      if (abort.signal.aborted || document.hidden) return;
      if (busy) { pending ||= retryWhenBusy; return; }
      busy = true;
      const result = await Promise.resolve().then(() => {
        supabase ??= createClient();
        return supabase.rpc("workspace_chats_list").abortSignal(abort.signal);
      }).catch(() => null);
      if (abort.signal.aborted) return;
      busy = false;
      if (!result || result.error) setError("Мессенджер недоступен. Повторяем подключение…");
      else {
        setClient(supabase ?? null);
        setError("");
        setSnapshot(result.data as Snapshot);
      }
      if (pending) { pending = false; onEvent(); }
    }
    refresh.current = () => void load();
    void load();
    const timer = window.setInterval(refresh.current, 3500);
    document.addEventListener("visibilitychange", onEvent);
    window.addEventListener(messengerChanged, onEvent);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onEvent);
      window.removeEventListener(messengerChanged, onEvent);
    };
  }, []);

  const activeChat = snapshot?.chats.find(chat => chat.id === selected);
  const chats = snapshot?.chats.filter(chat => (!unread || chat.unread > 0) && chat.title.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <main className={styles.messenger} data-open={Boolean(activeChat)} aria-label="Мессенджер">
      <aside className={styles.sidebar} aria-label="Чаты">
        <header className={styles.inboxHeader}>
          <div className={styles.inboxTitle}>
            <h1>Мессенджер</h1>
            <div className={styles.inboxActions}>
              {snapshot && <MessengerDesktopToggle key={snapshot.user_id} userId={snapshot.user_id} />}
              <button type="button" className={styles.newChat} onClick={() => setCreating(true)} disabled={!snapshot || !!error} title="Новый чат" aria-label="Новый чат"><Icon name="add" /></button>
            </div>
          </div>
          <label className={styles.search}>
            <Icon name="search" />
            <input aria-label="Поиск чатов" placeholder="Найти чат" value={search} onChange={event => setSearch(event.target.value)} />
          </label>
          <div className={styles.filters}>
            <button type="button" aria-pressed={!unread} onClick={() => setUnread(false)}>Все чаты</button>
            <button type="button" aria-pressed={unread} onClick={() => setUnread(true)}>Непрочитанные</button>
          </div>
        </header>
        <div className={styles.chats}>
          {error && <p className={styles.notice} role="status">{error}</p>}
          {!error && !snapshot && <p className={styles.notice}>Загружаем чаты…</p>}
          {!error && chats?.length === 0 && <p className={styles.notice}>{search ? "Чаты не найдены." : unread ? "Нет непрочитанных." : "Нажмите «+», чтобы начать чат."}</p>}
          {chats?.map(chat => (
            <button type="button" key={chat.id} className={styles.chat} aria-current={selected === chat.id ? "true" : undefined} onClick={() => setSelected(chat.id)}>
              <Avatar name={chat.title} path={chat.avatar_path} client={client ?? undefined} />
              <span className={styles.chatPreview}><strong>{chat.title}</strong><span>{chat.preview || "Нет сообщений"}</span></span>
              <span className={styles.chatStatus}>
                {chat.last_at && <time dateTime={chat.last_at}>{time.format(new Date(chat.last_at))}</time>}
                {chat.unread > 0 && <span className={styles.unread} aria-label={"Непрочитанных · " + chat.unread}>{chat.unread > 99 ? "99+" : chat.unread}</span>}
              </span>
            </button>
          ))}
        </div>
      </aside>
      {activeChat && client && snapshot
        ? <Conversation key={activeChat.id} chat={activeChat} client={client} userId={snapshot.user_id} onBack={() => setSelected(null)} onChanged={onChanged} />
        : <div className={styles.empty}><Icon name="chat" /><p>Выберите чат или начните новый</p></div>}
      {creating && client && <NewChat client={client} onClose={() => setCreating(false)} onCreated={id => {
        setSelected(id);
        setSearch("");
        setUnread(false);
        setCreating(false);
        onChanged();
      }} />}
    </main>
  );
}
