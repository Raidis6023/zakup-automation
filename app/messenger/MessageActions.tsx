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

export function MessageActions({ reactions, onReply, onReaction, disabled }: {
  reactions: Reaction[]; onReply: () => void; onReaction: (emoji: string) => void; disabled: boolean;
}) {
  const [picker, setPicker] = useState(false);
  return <>
    <div className={styles.messageActions} data-open={picker}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPicker(false); }}
      onKeyDown={event => { if (event.key === "Escape") setPicker(false); }}>
      <button type="button" className={styles.replyAction} aria-label="Ответить с цитатой" title="Ответить"
        onClick={() => { setPicker(false); onReply(); }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 6-5 5 5 5M4 11h10a6 6 0 0 1 6 6" />
        </svg>
      </button>
      <button type="button" aria-label="Добавить реакцию" title="Добавить реакцию" aria-expanded={picker}
        onClick={() => setPicker(!picker)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-13.2 2a4.7 4.7 0 0 0 8.4 0M9 9h.01M15 9h.01" />
        </svg>
      </button>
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
