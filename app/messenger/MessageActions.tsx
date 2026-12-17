"use client";
import { ChatIcon } from "./ChatIcon";
import { reactions as options, type Point } from "./chatInteractions";
import { Emoji } from "./Emoji";
import s from "./messenger.module.css";

// Keep existing reaction counts and the user's saved double-click preference.
const artwork: Record<string, string> = {
  "👍": "🫡", "❤️": "🥰", "🔥": "🤩", "👌": "😉", "👏": "🥳",
};
export function ReactionArt({ emoji }: { emoji: string }) {
  return <span className={s.reactionArt} aria-hidden="true">
    <Emoji symbol={artwork[emoji] ?? emoji} decorative />
  </span>;
}

export type Reaction = { emoji: string; count: number; mine: boolean };
export function MessageActions({
  reactions,
  onMore,
  onReply,
  onReaction,
  disabled,
}: {
  reactions: Reaction[];
  onMore: (point: Point) => void;
  onReply?: () => void;
  onReaction: (emoji: string) => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className={s.messageActions}>
        {onReply && (
          <button type="button" aria-label="Ответить" title="Ответить" onClick={onReply}>
            <ChatIcon name="reply" />
          </button>
        )}
        <button
          type="button"
          aria-label="Действия с сообщением"
          aria-haspopup="dialog"
          title="Ещё"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMore({ x: r.left + r.width / 2, y: r.bottom + 5 });
          }}
        >
          <ChatIcon name="more" />
        </button>
      </div>
      {reactions.length > 0 && (
        <div className={s.reactions} aria-label="Реакции">
          {reactions.map((r) => (
            <button
              key={r.emoji}
              type="button"
              aria-pressed={r.mine}
              disabled={disabled}
              aria-label={(options.find(([v]) => v === r.emoji)?.[1] || r.emoji) + " · " + r.count}
              title={options.find(([v]) => v === r.emoji)?.[1] || r.emoji}
              onClick={() => onReaction(r.emoji)}
            >
              <ReactionArt emoji={r.emoji} /> {r.count}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
