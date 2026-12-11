"use client";

import { useState } from "react";
import styles from "./messenger.module.css";

const emojis = ["👍", "❤️", "🔥", "👏", "😂", "👀"] as const;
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
        {emojis.map(emoji => <button type="button" key={emoji} aria-label={"Реакция " + emoji}
          aria-pressed={reactions.some(item => item.emoji === emoji && item.mine)} disabled={disabled}
          onClick={() => { onReaction(emoji); setPicker(false); }}>{emoji}</button>)}
      </div>}
    </div>
    {reactions.length > 0 && <div className={styles.reactions} aria-label="Реакции">
      {reactions.map(item => <button type="button" key={item.emoji} aria-pressed={item.mine} disabled={disabled}
        aria-label={item.emoji + " · " + item.count} onClick={() => onReaction(item.emoji)}>{item.emoji} {item.count}</button>)}
    </div>}
  </>;
}
