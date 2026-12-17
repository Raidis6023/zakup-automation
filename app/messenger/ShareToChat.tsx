"use client";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { createPortal } from "react-dom";
import { Modal, hub, signal, type ChatInfo } from "./Hub";
import s from "./messenger.module.css";

export function ShareToChat({ label, code, task }: { label: string; code?: string; task?: string }) {
  const [path, P] = useState(""),
    [chats, C] = useState<ChatInfo[]>(),
    [selected, S] = useState(""),
    [busy, B] = useState(false),
    [error, E] = useState(""),
    [request, R] = useState("");
  async function open() {
    const url = new URL(task ? "/tasks" : location.pathname, location.origin);
    if (url.origin !== location.origin) return;
    if (task) url.searchParams.set("task", task);
    if (code)
      url.searchParams.set(
        ["/ozon", "/wildberries", "/yandex-market"].includes(url.pathname) ? "focusStockDays" : "taskProduct",
        code,
      );
    P(url.href);
    E("");
    S("");
    C(undefined);
    R(crypto.randomUUID());
    try {
      const data = await hub<{ chats: ChatInfo[] }>(createClient(), "index");
      C(data.chats.filter((c) => c.kind !== "channel" || c.owner || c.moderator));
    } catch {
      E("Не удалось получить список чатов.");
    }
  }
  async function send() {
    if (!selected || busy) return;
    B(true);
    try {
      await hub(createClient(), "send", { chat: selected, request, value: label + "\n" + path });
      P("");
      signal();
    } catch {
      E("Не удалось отправить ссылку.");
    } finally {
      B(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="crm-launch"
        aria-label={"Поделиться в чате · " + label}
        onClick={(e) => {
          e.stopPropagation();
          void open();
        }}
      >
        В чат
      </button>
      {path &&
        createPortal(
          <div className={s.messageColors} onClick={(e) => e.stopPropagation()}>
            <Modal
              title="Отправить в чат"
              close={() => {
                if (!busy) P("");
              }}
            >
              <strong>{label}</strong>
              <small>{path}</small>
              <small>Участники увидят название и ссылку. Для открытия нужны права на раздел.</small>
              <select
                aria-label="Чат для отправки"
                value={selected}
                disabled={busy}
                onChange={(e) => S(e.target.value)}
              >
                <option value="">
                  {!chats ? "Загрузка…" : chats.length ? "Выберите чат" : "Нет доступных чатов"}
                </option>
                {chats?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              {error && <p role="alert">{error}</p>}
              <button type="button" disabled={busy || !selected} onClick={() => void send()}>
                {busy ? "Отправка…" : "Отправить ссылку"}
              </button>
            </Modal>
          </div>,
          document.body,
        )}
    </>
  );
}
