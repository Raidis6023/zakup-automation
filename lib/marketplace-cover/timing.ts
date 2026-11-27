export type Window = { start: string; end: string };

export function parseWindows(value: unknown, now = Date.now()): Window[] {
  if (!Array.isArray(value) || !value.length || value.length > 60) {
    throw new Error("Добавьте от 1 до 60 интервалов для фото B.");
  }
  const windows = value.map((item) => {
    const parse = (input: unknown) => {
      if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) {
        throw new Error("Укажите дату и время для каждого интервала.");
      }
      const date = new Date(input + ":00+07:00");
      if (!Number.isFinite(+date) ||
          new Date(+date + 7 * 3_600_000).toISOString().slice(0, 16) !== input) {
        throw new Error("Укажите корректную дату и время.");
      }
      return date.toISOString();
    };
    const start = parse(item?.start);
    const end = parse(item?.end);
    if (Date.parse(start) <= now || end <= start) {
      throw new Error("Интервал должен начинаться в будущем и заканчиваться после начала.");
    }
    return { start, end };
  }).sort((a, b) => a.start.localeCompare(b.start));

  if (windows.some((window, i) => i > 0 && window.start < windows[i - 1].end)) {
    throw new Error("Интервалы пересекаются.");
  }
  return windows;
}

export function currentSlot(windows: Window[], now: string) {
  const active = windows.find(window => window.start <= now && now < window.end);
  return {
    variant: active ? "B" : "A",
    next: active?.end ?? windows.find(window => now < window.start)?.start ?? null,
  } as const;
}
