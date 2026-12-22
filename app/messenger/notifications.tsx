"use client";

import { useEffect, useRef, useState } from "react";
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
  const [toast, setToast] = useState<UnreadChat | null>(null);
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
          setToast(null);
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
        if(fresh.length){
          const safe={...fresh[0],preview:undefined,batch:fresh.length>1?fresh.length:undefined};
          setToast(safe);
          notifyDesktop(user_id,safe);
        }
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

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return { unread, toast, dismiss: () => setToast(null) };
}

export function MessengerToast({ toast, dismiss }: { toast: UnreadChat | null; dismiss: () => void }) {
  if (!toast) return null;
  return (
    <aside className={styles.toast} aria-label="Оповещение мессенджера">
      <Link href={toast.batch?"/messenger?filter=unread":"/messenger?chat="+toast.id} onClick={dismiss}>
        <strong>{toast.preview ? toast.title : "Новое сообщение"}</strong>
        <span>{toast.batch?"Новые сообщения в чатах · "+toast.batch:toast.preview||toast.title}</span>
      </Link>
      <button type="button" onClick={dismiss} aria-label="Закрыть оповещение">
        ×
      </button>
    </aside>
  );
}
