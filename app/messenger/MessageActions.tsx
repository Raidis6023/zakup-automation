"use client";

import { useState } from "react";
import { Emoji } from "./Emoji";
import styles from "./messenger.module.css";

// Keep existing reaction IDs so stored counts stay attached to the same reaction.
const reactionOptions = {
  "👍": { symbol: "🫡", label: "Одобряю" },
  "❤️": { symbol: "🥰", label: "С любовью" },
  "🔥": { symbol: "🤩", label: "Огонь" },
  "👏": { symbol: "🥳", label: "Аплодирую" },
  "😂": { symbol: "😂", label: "Смешно" },
  "👀": { symbol: "👀", label: "Смотрю" },
} as const;
export type Reaction = { emoji: string; count: number; mine: boolean };

export function MessageActions({ reactions, onReply, onReaction, disabled, download }: {
  reactions: Reaction[]; onReply: () => void; onReaction: (emoji: string) => void; disabled: boolean;
  download?: { onClick: () => void; pending: boolean; disabled: boolean };
}) {
  const [picker, setPicker] = useState(false);
  return <>
    <div className={styles.messageActions} data-open={picker}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPicker(false); }}
      onKeyDown={event => { if (event.key === "Escape") setPicker(false); }}>
      <button type="button" aria-label="Ответить с цитатой" title="Ответить"
        onClick={() => { setPicker(false); onReply(); }}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M10 4 3 10.5l7 6.5v-4h3c3.4 0 5.8 1.7 7.5 4.5-.3-6.1-3.1-9.5-8-9.5H10V4Z" />
        </svg>
      </button>
      <button type="button" aria-label="Добавить реакцию" title="Добавить реакцию" aria-expanded={picker}
        onClick={() => setPicker(!picker)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-13.2 2a4.7 4.7 0 0 0 8.4 0M9 9h.01M15 9h.01" />
        </svg>
      </button>
      {download && <button type="button" disabled={download.disabled}
        aria-label={download.pending ? "Скачиваем фото" : "Скачать фото"} title="Скачать фото"
        onClick={() => { setPicker(false); download.onClick(); }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v13m-5-5 5 5 5-5M4 21h16" />
        </svg>
      </button>}
      {picker && <div className={styles.reactionPicker} role="group" aria-label="Выбрать реакцию">
        {Object.entries(reactionOptions).map(([emoji, { symbol, label }]) => <button type="button" key={emoji} aria-label={label} title={label}
          aria-pressed={reactions.some(item => item.emoji === emoji && item.mine)} disabled={disabled}
          onClick={() => { onReaction(emoji); setPicker(false); }}><Emoji symbol={symbol} decorative /></button>)}
      </div>}
    </div>
    {reactions.length > 0 && <div className={styles.reactions} aria-label="Реакции">
      {reactions.map(item => {
        const option = reactionOptions[item.emoji as keyof typeof reactionOptions];
        const label = option?.label ?? item.emoji;
        return <button type="button" key={item.emoji} aria-pressed={item.mine} disabled={disabled}
          aria-label={label + " · " + item.count} title={label} onClick={() => onReaction(item.emoji)}>
          <Emoji symbol={option?.symbol ?? item.emoji} decorative /> {item.count}
        </button>;
      })}
    </div>}
  </>;
}
