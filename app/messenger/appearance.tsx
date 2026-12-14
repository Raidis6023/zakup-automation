"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import type { createClient } from "@/lib/supabase/client";
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;

export function Avatar({ name, path, client, symbol }: { name: string; path?: string | null; client?: Client; symbol?: string | null }) {
  const [image, setImage] = useState<{ path: string; url: string } | null>(null);
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  useEffect(() => {
    if (!client || !path) return;
    let active = true;
    const load = () => {
      void client.storage.from("avatars").createSignedUrl(path, 3600).then(({ data }) => {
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

export const stickers = {
  ok: { icon: "👌", label: "Договорились" },
  thanks: { icon: "🧡", label: "Спасибо!" },
  fire: { icon: "🔥", label: "Огонь" },
  looking: { icon: "🔎", label: "Смотрю" },
  done: { icon: "✅", label: "Готово" },
  hello: { icon: "👋", label: "Привет!" },
};

export type StickerId = keyof typeof stickers;

const expressionPath = "/panda/messenger";
const stickerIds = Object.keys(stickers) as StickerId[];
const pandaEmoji = new Map(stickerIds.map(id => [stickers[id].icon, id]));
const graphemes = new Intl.Segmenter("ru", { granularity: "grapheme" });

export function Sticker({ id, decorative = false }: { id: StickerId; decorative?: boolean }) {
  const sticker = stickers[id];
  if (!sticker) return null;
  return <Image unoptimized className={styles.stickerArt} src={`${expressionPath}/stickers/${id}.webp`}
    alt={decorative ? "" : sticker.label} width={384} height={384} />;
}

export function MessageText({ text }: { text: string }) {
  if (!stickerIds.some(id => text.includes(stickers[id].icon))) return text;

  const parts: React.ReactNode[] = [];
  let plain = "";
  for (const { segment, index } of graphemes.segment(text)) {
    const id = pandaEmoji.get(segment);
    if (!id) { plain += segment; continue; }
    if (plain) parts.push(plain);
    plain = "";
    parts.push(<span className={styles.pandaEmoji} key={index}
      style={{ backgroundImage: `url("${expressionPath}/emoji/${id}.webp")` }}>{segment}</span>);
  }
  if (plain) parts.push(plain);
  return <>{parts}</>;
}

const standardEmoji = ["🙂", "😀", "😂", "😉", "😍", "🤔", "😅", "😮", "🙈", "😎", "😬", "🙃", "🙌", "👍", "👎", "👏", "🙏", "🤝", "💪", "❤️", "✨", "🎉", "👀", "📝", "📌", "📦", "📊", "💡", "🚀", "⚡", "⏳", "🫡"];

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
      ? <div className={styles.emojiList}>
        <div className={styles.emojis} role="group" aria-label="Эмодзи ПАНДЫ">
          {stickerIds.map(id => <button key={id} type="button" aria-label={stickers[id].label} title={stickers[id].label}
            onClick={() => onEmoji(stickers[id].icon)}><MessageText text={stickers[id].icon} /></button>)}
        </div>
        <div className={styles.emojis} role="group" aria-label="Стандартные эмодзи">
          {standardEmoji.map(item => <button key={item} type="button" onClick={() => onEmoji(item)}>{item}</button>)}
        </div>
      </div>
      : <div className={styles.stickers}>{stickerIds.map(id => (
        <button key={id} type="button" aria-label={stickers[id].label} title={stickers[id].label}
          onClick={() => onSticker(id)} disabled={!canSend}><Sticker id={id} decorative /></button>
      ))}</div>}
  </div>;
}
