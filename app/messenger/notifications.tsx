"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import setting from "../settings/settings.module.css";
import styles from "./messenger.module.css";

export const messengerChanged = "panda:messenger-changed";
export const messengerViewed = "panda:messenger-viewed";

type UnreadChat = {
  id: string;
  title: string;
  count: number;
  latest: number;
  preview?: string;
  muted: boolean;
  notify_id?: number|null;
  batch?:number;
};
type Unread = { user_id: string; chats: UnreadChat[] };

const desktopKey = (userId: string) => "panda-messenger-desktop:" + userId;

function desktopEnabled(userId: string) {
  try {
    return (
      "Notification" in window &&
      Notification.permission === "granted" &&
      localStorage.getItem(desktopKey(userId)) === "on"
    );
  } catch {
    return false;
  }
}

export function MessengerDesktopToggle({ userId }: { userId: string }) {
  const [enabled, setEnabled] = useState(false);
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    const sync = () => {
      setSupported("Notification" in window);
      setEnabled(desktopEnabled(userId));
      setDenied("Notification" in window && Notification.permission === "denied");
    };
    void Promise.resolve().then(sync);
    window.addEventListener("focus", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("storage", sync);
    };
  }, [userId]);

  async function toggle() {
    setBusy(true);
    try {
      if (enabled) {
        localStorage.removeItem(desktopKey(userId));
        setEnabled(false);
        return;
      }
      const permission = await Notification.requestPermission();
      setDenied(permission === "denied");
      if (permission !== "granted") return;
      localStorage.setItem(desktopKey(userId), "on");
      setEnabled(true);
    } catch {
      setDenied(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={setting.settings}>
      <section>
        <h2>Мессенджер</h2>
        <button
          className={setting.notificationRow}
          type="button"
          role="switch"
          aria-checked={enabled}
          disabled={!supported || busy}
          onClick={() => void toggle()}
          aria-describedby="notify-description"
        >
          Все уведомления <span aria-hidden="true" />
        </button>
        <p id="notify-description" className={setting.notificationHint} role="status">
          {!supported
            ? "В этом браузере уведомления недоступны."
            : denied
              ? "Разрешите уведомления для ПАНДЫ в настройках браузера."
              : "Показывать новые сообщения на рабочем столе, когда вкладка ПАНДЫ открыта в фоне. Настройки отдельных чатов сохранятся."}
        </p>
      </section>
    </div>
  );
}

function notifyDesktop(userId: string, chat: UnreadChat) {
  if ((!document.hidden && document.hasFocus()) || !desktopEnabled(userId)) return;
  try {
    const notice = new Notification(chat.batch?"Новые сообщения · "+chat.batch+" чатов":chat.preview ? chat.title : "Новое сообщение в ПАНДЕ", {
      body: chat.preview,
      tag: "panda-messenger:" + chat.id,
    });
    notice.onclick = () => {
      window.focus();
      window.location.assign(chat.batch?"/messenger?filter=unread":"/messenger?chat="+chat.id);
      notice.close();
    };
  } catch {
    /* The in-app card is still available in browsers without desktop notifications. */
  }
}

export function useMessengerNotifications(pathname: string, disabled = false) {
  const [unread, setUnread] = useState(0);
  const [queue, setQueue] = useState<UnreadChat[]>([]);
  const active = useRef<string | null>(null);
  const currentPath = useRef(pathname);

  useEffect(() => {
    currentPath.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (disabled) return;
    const abort = new AbortController();
    let client: ReturnType<typeof createClient>;
    try {
      client = createClient();
    } catch {
      return;
    }
    let busy = false;
    let pending = false;
    let owner: string | null = null;
    let channel: ReturnType<typeof client.channel> | undefined;
    let seen = new Map<string, number>();
    const onView = (event: Event) => {
      active.current = (event as CustomEvent<string | null>).detail;
    };
    const refresh = () => {
      void load();
    };
    async function load() {
      if (abort.signal.aborted) return;
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      try {
        const { data, error } = await client
          .rpc("workspace_messenger_hub", { p_op: "unread" })
          .abortSignal(abort.signal);
        if (error || abort.signal.aborted) return;
        const { user_id, chats } = data as Unread;
        const sameUser = owner === user_id;
        if (!sameUser) {
          if (channel) void client.removeChannel(channel);
          owner = user_id;
          seen = new Map();
          setQueue([]);
          channel = client
            .channel("workspace-messenger:" + user_id)
            .on(
              "postgres_changes",
              {
                event: "*",
                schema: "public",
                table: "workspace_chat_signals",
                filter: "user_id=eq." + user_id,
              },
              () => {
                window.dispatchEvent(new Event(messengerChanged));
              },
            )
            .subscribe((status) => {
              if (status === "SUBSCRIBED") refresh();
            });
        }
        const fresh = sameUser ? chats.filter(chat=>!chat.muted &&
          (chat.notify_id??chat.latest)>(seen.get(chat.id)??0) &&
          (document.hidden || !document.hasFocus() || currentPath.current!=="/messenger" || active.current!==chat.id)
        ) : [];
        setQueue(previous => {
          const remaining = previous.filter(item => chats.some(chat => chat.id === item.id && !chat.muted
            && (chat.notify_id ?? chat.latest) === (item.notify_id ?? item.latest)));
          return [...fresh, ...remaining].sort((a, b) => (b.notify_id ?? b.latest) - (a.notify_id ?? a.latest));
        });
        if (fresh.length) notifyDesktop(user_id, {
          ...fresh[0], preview: undefined, batch: fresh.length > 1 ? fresh.length : undefined,
        });
        for(const chat of chats)seen.set(chat.id,Math.max(seen.get(chat.id)??0,chat.latest));
        setUnread(chats.reduce((total, chat) => total + chat.count, 0));
      } finally {
        busy = false;
        if (pending) {
          pending = false;
          refresh();
        }
      }
    }
    refresh();
    const timer = window.setInterval(refresh, 12000);
    window.addEventListener(messengerChanged, refresh);
    window.addEventListener(messengerViewed, onView);
    window.addEventListener("focus", refresh);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      if (channel) void client.removeChannel(channel);
      window.removeEventListener(messengerChanged, refresh);
      window.removeEventListener(messengerViewed, onView);
      window.removeEventListener("focus", refresh);
    };
  }, [disabled]);

  const toast = queue[0] ?? null;
  return { unread, toast, dismiss: () => setQueue(items => items.filter(item => item !== toast)) };
}

type ToastProps = { sidebarRef: RefObject<HTMLElement | null>; dismiss: () => void };

export function MessengerToast({ toast, ...props }: ToastProps & { toast: UnreadChat | null }) {
  return toast && <MessageCard toast={toast} {...props} />;
}

type Preview = { id: number; created_at: string; sender_name: string; body?: string; file_name?: string; sticker?: string; removed?: string };
const messageTime = new Intl.DateTimeFormat("ru-RU", {hour: "2-digit", minute: "2-digit"});

function MessageCard({ toast, sidebarRef, dismiss }: ToastProps & { toast: UnreadChat }) {
  const viewport = useRef<HTMLDivElement>(null);
  const target = toast.notify_id ?? toast.latest;
  const [preview, setMessage] = useState<Preview>();
  const message = preview?.id === target ? preview : undefined;
  const [closingId, setClosing] = useState<number>();
  const [failedId, setFailed] = useState<number>();
  const closing = closingId === target;
  const failed = failedId === target;

  useLayoutEffect(() => {
    const sidebar = sidebarRef.current;
    const footer = sidebar?.querySelector(".home-workspaces-secondary");
    const slot = viewport.current;
    if (!sidebar || !slot) return;
    const measure = () => {
      const rect = sidebar.getBoundingClientRect();
      const top = footer?.getBoundingClientRect().top;
      const left = Math.max(0, rect.right);
      const height = top && rect.bottom > top ? rect.bottom - top : 134;
      Object.assign(slot.style, {
        left: left + "px", width: (rect.width >= 200 ? rect.width : 264) + "px",
        height: Math.max(108, height) + "px", bottom: Math.max(0, window.innerHeight - rect.bottom) + "px",
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sidebar);
    if (footer) observer.observe(footer);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [sidebarRef]);

  useEffect(() => {
    // In a group, the chat title isn't the sender. A mention can precede the latest post.
    const abort = new AbortController();
    void createClient().rpc("workspace_messenger_hub", {p_op: "page", p_args: {chat: toast.id, target}})
      .abortSignal(abort.signal).then(({data, error}) => {
        if (!error && !abort.signal.aborted) {
          setMessage((data as {messages: Preview[]}).messages.find(item => item.id === target));
        }
      });
    return () => abort.abort();
  }, [toast.id, target]);

  async function markRead() {
    setFailed(undefined);
    setClosing(target);
    const [result] = await Promise.all([
      createClient().rpc("workspace_chat_mark_read", {p_chat: toast.id, p_message: target}),
      new Promise(resolve => window.setTimeout(resolve, 210)),
    ]);
    if (result.error) {
      setFailed(target);
      setClosing(current => current === target ? undefined : current);
      return;
    }
    dismiss();
    window.dispatchEvent(new Event(messengerChanged));
  }

  const fallback = target === toast.latest ? toast.preview : undefined;
  const text = message?.removed ? "Сообщение удалено" : message?.body || message?.file_name ||
    (message?.sticker ? "Стикер" : fallback || "Новое сообщение");
  return <div className={styles.toastViewport} ref={viewport}>
    <section className={styles.toast} data-closing={closing} aria-label="Оповещение мессенджера">
      <Link href={"/messenger?chat=" + toast.id} onClick={dismiss} aria-live="polite">
        <div className={styles.toastHeading}>
          <strong>{message?.sender_name || toast.title}</strong>
          {message?.created_at && <time dateTime={message.created_at}>{messageTime.format(new Date(message.created_at))}</time>}
        </div>
        <span>{failed ? "Не удалось отметить как прочитанное" : text}</span>
      </Link>
      <button type="button" onClick={markRead} disabled={closing}>Прочитать</button>
    </section>
  </div>;
}
