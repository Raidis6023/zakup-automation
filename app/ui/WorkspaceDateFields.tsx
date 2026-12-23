"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./WorkspaceDateFields.module.css";

type ChangeValue = (event: { target: { value: string } }) => void;

type FieldProps = {
  value: string;
  onChange: ChangeValue;
  disabled?: boolean;
  required?: boolean;
  /** Messaging uses the device timezone. Business deadlines default to Krasnoyarsk. */
  localTime?: boolean;
  min?: string;
  max?: string;
  step?: number;
  className?: string;
  style?: CSSProperties;
  placeholder?: string;
  title?: string;
  "aria-label"?: string;
};

export type ChoiceOption = { value: string; label: string };

const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const two = (n: number) => String(n).padStart(2, "0");
const formatKey = (year: number, month: number, day: number) =>
  String(year) + "-" + two(month + 1) + "-" + two(day);
const isDateKey = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(key);
const isTimeKey = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function todayKrasnoyarsk() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Krasnoyarsk", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return pick("year") + "-" + pick("month") + "-" + pick("day");
}
function currentTimeKrasnoyarsk() {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Krasnoyarsk", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date());
}
function displayDate(value: string) {
  if (!isDateKey(value)) return "";
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("ru-RU", {
    day: "2-digit", month: "2-digit", year: "numeric",
  });
}
function displayLongDate(value: string) {
  if (!isDateKey(value)) return value;
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("ru-RU", {
    day: "numeric", month: "long", year: "numeric",
  });
}
function todayKey(localTime?: boolean) {
  if (!localTime) return todayKrasnoyarsk();
  const now = new Date();
  return formatKey(now.getFullYear(), now.getMonth(), now.getDate());
}
function timeKey(localTime?: boolean) {
  if (!localTime) return currentTimeKrasnoyarsk();
  const now = new Date();
  return two(now.getHours()) + ":" + two(now.getMinutes());
}
function initialMonth(value: string) {
  const key = isDateKey(value) ? value : todayKrasnoyarsk();
  const [year, month] = key.split("-").map(Number);
  return new Date(year, month - 1, 1);
}
function CalendarGlyph() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.glyph}>
    <rect x="3" y="5" width="18" height="16" rx="3" />
    <path d="M7 3v4M17 3v4M3 10h18" />
  </svg>;
}
function ClockGlyph() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.glyph}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v6l4 2" />
  </svg>;
}
export function Chevron({ left = false }: { left?: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.chevron}>
    <path d={left ? "M14 5l-7 7 7 7" : "M10 5l7 7-7 7"} />
  </svg>;
}

/**
 * All popovers share one layer and positioning scheme.
 * Rendering in a portal prevents clipping by finance and VED tables.
 */
export function PickerPopover({
  anchor, onClose, children, width = 320, choice = false,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  choice?: boolean;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: 8, top: 8 });
  const [tokens, setTokens] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    // Popovers live on document.body. Copy the active workspace/theme tokens
    // from their actual button so Ozon/WB/Yandex and dark mode keep their colors.
    if (anchor.current) {
      const computed = window.getComputedStyle(anchor.current);
      const themeTokens: Record<string, string> = {};
      for (const key of [
        "--ws-blue", "--ws-text", "--ws-text-muted", "--ws-surface",
        "--ws-surface-soft", "--ws-border", "--ws-shadow-popup", "--surface", "--surface-soft",
        "--text", "--text-muted", "--border",
      ]) {
        const color = computed.getPropertyValue(key).trim();
        if (color) themeTokens[key] = color;
      }
      setTokens(themeTokens);
    }
    const reposition = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const preferred = choice ? Math.max(width, rect.width) : width;
      const w = Math.min(preferred, window.innerWidth - 16);
      if (choice && popup.current) popup.current.style.width = w + "px";
      const h = popup.current?.offsetHeight ?? 410;
      const x = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
      const below = rect.bottom + 7;
      const y = below + h <= window.innerHeight - 8
        ? below
        : Math.max(8, rect.top - h - 7);
      setPlace({ left: x, top: y });
    };
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [anchor, width, choice]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      const node = event.target as Node;
      if (!popup.current?.contains(node) && !anchor.current?.contains(node)) onClose();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); anchor.current?.focus(); }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [anchor, onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={popup}
      className={styles.popover}
      style={{ ...tokens, width: "min(" + width + "px, calc(100vw - 16px))", left: place.left, top: place.top } as CSSProperties}
      data-workspace-picker-popup=""
      data-workspace-choices={choice ? "" : undefined}
      role={choice ? undefined : "dialog"}
      aria-label={choice ? undefined : "Выбор даты или времени"}
    >{children}</div>, anchor.current?.closest("dialog[open]") ?? document.body
  );
}

export function monthCells(month: Date) {
  const year = month.getFullYear(), mon = month.getMonth();
  const mondayOffset = (new Date(year, mon, 1).getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => {
    const d = new Date(year, mon, index - mondayOffset + 1);
    return {
      key: formatKey(d.getFullYear(), d.getMonth(), d.getDate()),
      number: d.getDate(),
      other: d.getMonth() !== mon,
    };
  });
}

export { MONTHS, WEEKDAYS, displayLongDate, initialMonth };

function CalendarPanel({
  value, min, max, choose, clear, localTime,
}: {
  value: string;
  min?: string;
  max?: string;
  localTime?: boolean;
  choose: (next: string) => void;
  clear?: () => void;
}) {
  const today = todayKey(localTime);
  const [month, setMonth] = useState(() => initialMonth(value || today));
  const [cursor, setCursor] = useState(value || today);
  const focusDay = useRef(true);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (focusDay.current) active.current?.focus({ preventScroll: true });
    focusDay.current = false;
  }, [cursor, month]);
  const cells = useMemo(() => monthCells(month), [month]);
  const shift = (delta: number) => {
    const next = new Date(month.getFullYear(), month.getMonth() + delta, 1);
    setMonth(next);
    setCursor(formatKey(next.getFullYear(), next.getMonth(), 1));
  };
  const allowed = (date: string) => (!min || date >= min) && (!max || date <= max);
  const focusKey = allowed(cursor) ? cursor : cells.find(d => !d.other && allowed(d.key))?.key;
  const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  return <>
    <div className={styles.monthHeader}>
      <button type="button" className={styles.arrow} aria-label="Предыдущий месяц"
        onClick={() => shift(-1)}><Chevron left /></button>
      <strong>{MONTHS[month.getMonth()]} {month.getFullYear()}</strong>
      <button type="button" className={styles.arrow} aria-label="Следующий месяц"
        onClick={() => shift(1)}><Chevron /></button>
    </div>
    <div className={styles.weekdays}>{WEEKDAYS.map(d => <span key={d}>{d}</span>)}</div>
    <div className={styles.days}>{cells.map(item =>
      <button
        type="button"
        key={item.key}
        ref={item.key === focusKey ? active : undefined}
        tabIndex={item.key === focusKey ? 0 : -1}
        onKeyDown={event => {
          const offset = offsets[event.key];
          if (!offset) return;
          event.preventDefault();
          event.stopPropagation();
          const [y, m, d] = item.key.split("-").map(Number);
          const next = new Date(y, m - 1, d + offset);
          const key = formatKey(next.getFullYear(), next.getMonth(), next.getDate());
          if (!allowed(key)) return;
          focusDay.current = true;
          setCursor(key);
          if (next.getMonth() !== month.getMonth()) setMonth(initialMonth(key));
        }}
        className={[
          styles.day,
          item.other ? styles.otherMonth : "",
          item.key === today ? styles.today : "",
          item.key === value ? styles.selected : "",
        ].filter(Boolean).join(" ")}
        aria-label={displayLongDate(item.key)}
        aria-pressed={item.key === value}
        disabled={!allowed(item.key)}
        onClick={() => choose(item.key)}
      >{item.number}</button>
    )}</div>
    <button className={styles.todayButton} type="button" disabled={!allowed(today)}
      onClick={() => choose(today)}>Сегодня, {displayLongDate(today)}</button>
    {value && clear && <button className={styles.clearButton} type="button"
      onClick={clear}>Очистить дату</button>}
  </>;
}

export function DateField({
  value, onChange, disabled = false, className = "", style, placeholder = "дд.мм.гггг",
  min, max, title, required, localTime, variant = "default", "aria-label": ariaLabel,
}: FieldProps & { variant?: "default" | "compact" | "inline" }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button ref={button} type="button"
      className={[styles.trigger, variant === "inline" ? styles.inlineDate : variant === "compact" ? styles.compactDate : "", className].filter(Boolean).join(" ")}
      data-workspace-field="date"
      style={style} aria-description={title}
      aria-label={ariaLabel || "Выберите дату"}
      aria-haspopup="dialog" aria-expanded={open}
      disabled={disabled}
      onClick={() => setOpen(v => !v)}>
      <span className={value ? styles.value : styles.placeholder}>{displayDate(value) || placeholder}</span>
      {variant !== "inline" && <CalendarGlyph />}
    </button>
    {open && !disabled && <PickerPopover anchor={button} onClose={() => setOpen(false)}>
      <CalendarPanel localTime={localTime} value={value} min={min} max={max} choose={next => {
        onChange({ target: { value: next } });
        setOpen(false);
        button.current?.focus({ preventScroll: true });
      }} clear={!required ? () => {
        onChange({ target: { value: "" } });
        setOpen(false);
        button.current?.focus({ preventScroll: true });
      } : undefined} />
    </PickerPopover>}
  </>;
}

const HOURS = Array.from({ length: 24 }, (_, i) => two(i));
const MINUTES = Array.from({ length: 60 }, (_, i) => two(i));

function TimePanel({ value, onPick, onDone, clear, localTime }: {
  localTime?: boolean;
  value: string;
  onPick: (next: string) => void;
  onDone: () => void;
  clear?: () => void;
}) {
  // Keep hour selection local. Persist only on minute click so saved-note
  // updates cannot temporarily disable and close the popover.
  const initialHour = isTimeKey(value) ? value.slice(0, 2) : "09";
  const initialMinute = isTimeKey(value) ? value.slice(3, 5) : "00";
  const [hour, setHour] = useState(initialHour);
  const [minute, setMinute] = useState(initialMinute);
  const hourList = useRef<HTMLDivElement>(null), minuteList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    hourList.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    if (hourList.current) hourList.current.scrollTop = Math.max(0, Number(hour) * 32 - 85);
    if (minuteList.current) minuteList.current.scrollTop = Math.max(0, Number(minute) * 32 - 85);
  }, []);
  return <>
    <div className={styles.timeHeader}>{localTime ? "Время отправки" : "Время по Красноярску"} <strong>{hour}:{minute}</strong></div>
    <div className={styles.timeColumns}>
      <div className={styles.timeColumn}>
        <span>Часы</span>
        <div ref={hourList} className={styles.timeChoices}>
          {HOURS.map(h => <button type="button" key={h}
            className={h === hour ? styles.timeSelected : ""}
            aria-pressed={h === hour}
            onClick={() => setHour(h)}>{h}</button>)}
        </div>
      </div>
      <div className={styles.timeColumn}>
        <span>Минуты</span>
        <div ref={minuteList} className={styles.timeChoices}>
          {MINUTES.map(m => <button type="button" key={m}
            className={m === minute ? styles.timeSelected : ""}
            aria-pressed={m === minute}
            onClick={() => { setMinute(m); onPick(hour + ":" + m); onDone(); }}>{m}</button>)}
        </div>
      </div>
    </div>
    <button type="button" className={styles.todayButton}
      onClick={() => { onPick(timeKey(localTime)); onDone(); }}>
      {localTime ? "Сейчас" : "Сейчас по Красноярску"}
    </button>
    {value && clear && <button type="button" className={styles.clearButton}
      onClick={clear}>Очистить время</button>}
  </>;
}

export function TimeField({
  value, onChange, disabled = false, className = "", style,
  placeholder = "--:--", title, required, localTime, "aria-label": ariaLabel,
}: FieldProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button ref={button} type="button"
      data-workspace-field="time"
      className={[styles.trigger, className].filter(Boolean).join(" ")}
      style={style} aria-description={title}
      aria-label={ariaLabel || "Выберите время"}
      aria-haspopup="dialog" aria-expanded={open}
      disabled={disabled} onClick={() => setOpen(v => !v)}>
      <span className={isTimeKey(value) ? styles.value : styles.placeholder}>
        {isTimeKey(value) ? value : placeholder}
      </span>
      <ClockGlyph />
    </button>
    {open && !disabled && <PickerPopover anchor={button} width={270} onClose={() => setOpen(false)}>
      <TimePanel value={value} localTime={localTime}
        onPick={next => onChange({ target: { value: next } })}
        onDone={() => { setOpen(false); button.current?.focus({ preventScroll: true }); }}
        clear={!required ? () => {
          onChange({ target: { value: "" } });
          setOpen(false);
        } : undefined} />
    </PickerPopover>}
  </>;
}

/** A local, controlled YYYY-MM-DDTHH:mm value, compatible with the former datetime-local input. */
export function DateTimeField({ value, onChange, disabled = false, className = "", style,
  localTime, "aria-label": ariaLabel,
}: FieldProps) {
  const day = /^\d{4}-\d{2}-\d{2}T/.test(value) ? value.slice(0, 10) : "";
  const clock = isTimeKey(value.slice(11, 16)) ? value.slice(11, 16) : "";
  const update = (next: string) => onChange({ target: { value: next } });
  return <div className={[styles.dateTime, className].filter(Boolean).join(" ")} style={style}>
    <div className={styles.dateSegment}>
      <DateField localTime={localTime} value={day} disabled={disabled}
        aria-label={(ariaLabel || "Дата и время") + ": дата"}
        onChange={event => update(event.target.value
          ? event.target.value + "T" + (clock || "09:00") : "")} />
    </div>
    <div className={styles.timeSegment}>
      <TimeField localTime={localTime} value={clock} disabled={disabled}
        aria-label={(ariaLabel || "Дата и время") + ": время"}
        onChange={event => update(event.target.value
          ? (day || todayKey(localTime)) + "T" + event.target.value : "")} />
    </div>
  </div>;
}

export function ChoiceField({ value, onChange, options, disabled = false, label, variant = "inline" }: {
  value: string;
  onChange: (next: string) => void;
  options: ChoiceOption[];
  disabled?: boolean;
  label: string;
  variant?: "inline" | "field";
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.value === value);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || disabled) return;
    const current = list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
      ?? list.current?.querySelector<HTMLButtonElement>('button');
    current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: "nearest" });
  }, [open, disabled]);
  return <>
    <button ref={button} type="button" disabled={disabled}
      className={[styles.choiceTrigger, variant === "field" ? styles.fieldTrigger : ""].filter(Boolean).join(" ")}
      data-workspace-field={variant === "field" ? "choice" : undefined}
      aria-label={label} aria-haspopup="listbox" aria-expanded={open}
      onClick={() => setOpen(v => !v)}>
      <span>{selected?.label || value}</span><Chevron />
    </button>
    {open && !disabled && <PickerPopover anchor={button} choice width={236} onClose={() => setOpen(false)}>
      <div ref={list} role="listbox" aria-label={label}
        onKeyDown={event => {
          if (event.key === "Tab") {
            setOpen(false);
            button.current?.focus();
            return;
          }
          const items = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          items[Math.max(0, Math.min(items.length - 1, next))]?.focus();
        }}>
        {options.map(option => <button key={option.value} type="button" role="option"
          aria-selected={option.value === value}
          onClick={() => { onChange(option.value); setOpen(false); button.current?.focus(); }}>
          {option.label}
        </button>)}
      </div>
    </PickerPopover>}
  </>;
}
