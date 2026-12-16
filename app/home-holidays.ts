const annualHolidays = [
  {
    id: "panda-birthday",
    firstDate: "2026-10-01",
    title: "День рождения ПАНДЫ",
    caption: "ПАНДА появилась 1 октября 2026 года",
    symbol: "🎂",
  },
] as const;

const calendarDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Krasnoyarsk",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function getActiveHomeHoliday(now = new Date()) {
  const parts = calendarDate.formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  const date = `${year}-${month}-${day}`;

  return annualHolidays.find(({ firstDate }) => (
    date >= firstDate && date.slice(5) === firstDate.slice(5)
  )) ?? null;
}
