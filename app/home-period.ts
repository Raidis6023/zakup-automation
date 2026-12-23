import { shift, type Period } from "./manager/report";

const months = ["января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const short = ["янв.", "февр.", "мар.", "апр.", "мая", "июня",
  "июля", "авг.", "сент.", "окт.", "нояб.", "дек."];

export function periodLabels({ from, to }: Period) {
  const [y, m, d] = from.split("-");
  const [year, month, day] = to.split("-");
  const sameDay = from === to;
  const sameMonth = m === month && y === year;
  const numeric = sameDay ? `${d}.${m}.${y}`
    : `${d}.${m}${y === year ? "" : "." + y}–${day}.${month}.${year}`;
  if (y !== year) return { full: numeric.replace("–", " – "), short: numeric, numeric };
  const days = sameDay ? String(+d) : `${+d}–${+day}`;
  const between = `${+d} ${short[+m - 1]} – ${+day} ${short[+month - 1]} ${year}`;
  return {
    full: sameMonth ? `${days} ${months[+m - 1]} ${year}` : between,
    short: sameMonth ? `${days} ${short[+m - 1]} ${year}` : between,
    numeric,
  };
}

export function orderedRange(a: string, b: string): Period {
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

// Calendar months ending yesterday, clamped at the last day of a shorter month.
function monthsBack(today: string, count: number) {
  const [year, month, day] = today.split("-").map(Number);
  const target = month - 1 - count;
  const last = new Date(Date.UTC(year, target + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, target, Math.min(day, last))).toISOString().slice(0, 10);
}

export function quickPeriods(yesterday: string) {
  const today = shift(yesterday, 1);
  return [
    { label: "Вчера", from: yesterday },
    { label: "7 дней", from: shift(yesterday, -6) },
    { label: "28 дней", from: shift(yesterday, -27) },
    { label: "Квартал", from: monthsBack(today, 3) },
    { label: "Год", from: monthsBack(today, 12) },
  ];
}
