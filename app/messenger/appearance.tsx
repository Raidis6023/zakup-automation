"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import type { createClient } from "@/lib/supabase/client";
import { groupPhotoBucket } from "./groupPhoto";
import { Emoji } from "./Emoji";
import { pandaEmoji } from "./pandaEmoji";
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;

export function Avatar({ name, path, client, symbol }: { name: string; path?: string | null; client?: Client; symbol?: string | null }) {
  const [image, setImage] = useState<{ path: string; url: string } | null>(null);
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  useEffect(() => {
    if (!client || !path) return;
    let active = true;
    const load = () => {
      void client.storage.from(path.startsWith("groups/") ? groupPhotoBucket : "avatars").createSignedUrl(path, 3600).then(({ data }) => {
        if (active && data) setImage({ path, url: data.signedUrl });
      });
    };
    load();
    const timer = window.setInterval(load, 45 * 60 * 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [client, path]);

  return <span className={styles.avatar} aria-hidden="true">
    {symbol || initials}
    {/* Private signed URLs are served directly by the workspace Storage origin. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {image && image.path === path && <img alt="" src={image.url} loading="lazy" decoding="async" onError={() => setImage(null)} />}
  </span>;
}

const stickers = {
  "hello": "Привет!",
  "thanks": "Спасибо!",
  "ok": "Договорились",
  "looking": "Смотрю",
  "done": "Готово",
  "fire": "Огонь!",
  "v-rabote": "В работе",
  "minutku": "Минутку",
  "est-vopros": "Есть вопрос",
  "otpravil": "Отправил",
  "ne-shoditsya": "Не сходится",
  "popravlyu": "Поправлю",
  "hahaha": "Хахахаха",
  "poceluy": "Поцелуй",
  "ustal": "Устал",
  "zloy": "Злой",
  "umilenie": "Умиление",
  "ne-soglasovano": "Не согласовано",
  "oy": "Ой",
  "fuh": "Фух",
  "obnimayu": "Обнимаю",
  "ura": "Ура!",
} as const;

export type StickerId = keyof typeof stickers;

export function Sticker({ id, decorative = false, thumbnail = false }: {
  id: StickerId; decorative?: boolean; thumbnail?: boolean;
}) {
  return <Image unoptimized className={thumbnail ? styles.stickerThumbnail : styles.stickerArt} src={`/panda/messenger/stickers-v2/${id}.webp`}
    alt={decorative ? "" : stickers[id]} width={512} height={512} />;
}

export function Expressions({ onEmoji, onSticker, close, canSend }: {
  onEmoji: (emoji: string) => void; onSticker: (sticker: StickerId) => void; close: () => void; canSend: boolean;
}) {
  const [tab, setTab] = useState<"emoji" | "stickers">("emoji");
  return <div className={styles.expressions} aria-label="Эмодзи и стикеры" onKeyDown={event => {
    if (event.key === "Escape") { event.stopPropagation(); close(); }
  }}>
    <div className={styles.filters}>
      <button type="button" aria-pressed={tab === "emoji"} onClick={() => setTab("emoji")}>Эмодзи</button>
      <button type="button" aria-pressed={tab === "stickers"} onClick={() => setTab("stickers")}>Стикеры</button>
      <button type="button" className={styles.closeExpressions} aria-label="Закрыть эмодзи и стикеры" onClick={close}>×</button>
    </div>
    {tab === "emoji"
      ? <div className={styles.emojis}>{pandaEmoji.map(({ symbol, label }) => (
        <button key={symbol} type="button" title={label} aria-label={label} onClick={() => onEmoji(symbol)}>
          <Emoji symbol={symbol} decorative />
        </button>
      ))}</div>
      : <div className={styles.stickers}>{(Object.keys(stickers) as StickerId[]).map(id => (
        <button key={id} type="button" aria-label={stickers[id]} title={stickers[id]} onClick={() => onSticker(id)} disabled={!canSend}><Sticker id={id} decorative /></button>
      ))}</div>}
  </div>;
}
