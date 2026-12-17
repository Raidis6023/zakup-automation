// Local calendar days, including midnight, DST and year boundaries.
const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
export function chatTimestamp(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (!Number.isFinite(date.valueOf())) return "";
  if (date.toDateString() === now.toDateString()) return clock.format(date);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? "Вчера" : "Давно";
}

export function mentionAt(text: string, caret: number) {
  const match = /(?:^|[\s([{])@([\p{L}\p{M}\p{N}_.-]{0,64})$/u.exec(text.slice(0, caret));
  if (!match) return null;
  return { start: caret - match[1].length - 1, end: caret, query: match[1].toLocaleLowerCase("ru") };
}
export function insertMention(text: string, start: number, end: number, name: string) {
  const mention = "@" + name.trim();
  const tail = text.slice(end);
  const space = /^\s/.test(tail) ? "" : " ";
  const prefix = text.slice(0, start) + mention + space;
  return { text: prefix + tail, caret: prefix.length + (space ? 0 : 1) };
}
export type Point = { x: number; y: number };
export const reactions = [
  ["👍", "Одобряю"],
  ["❤️", "Нравится"],
  ["😂", "Смешно"],
  ["🔥", "Огонь"],
  ["😭", "До слёз"],
  ["😍", "Восторг"],
  ["👌", "Отлично"],
  ["👏", "Аплодирую"],
  ["👀", "Смотрю"],
] as const;
