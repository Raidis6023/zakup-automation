"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { orderedRange, periodLabels, quickPeriods } from "../home-period";
import { periodError, shift, type Period } from "../manager/report";
import {
  Chevron, displayLongDate, initialMonth, MONTHS, monthCells, PickerPopover, WEEKDAYS,
} from "./WorkspaceDateFields";
import styles from "./WorkspaceDateFields.module.css";

type Props = {
  label: string;
  period: Period;
  yesterday: string;
  maxDate?: string;
  variant?: "card" | "field";
  disabled?: boolean;
  onClear?: () => void;
  onChange: (range: Period) => void;
};

export default function PeriodPicker({ label, period, yesterday, maxDate = yesterday, variant = "field", disabled, onChange, onClear }: Props) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const empty = onClear && !period.from && !period.to;
  const text = empty ? { full: "За всё время", short: "За всё время", numeric: "За всё время" } : periodLabels(period);
  function finish(range?: Period) {
    setOpen(false);
    if (range) onChange(range);
    else onClear?.();
    anchor.current?.focus({ preventScroll: true });
  }
  return <>
    <button type="button" ref={anchor} data-workspace-field="period"
      className={variant === "card" ? "home-marketplace-period-control" : styles.trigger + " " + styles.rangeTrigger}
      aria-label={`Период · ${label} · ${text.full}`} aria-haspopup="dialog" aria-expanded={open}
      disabled={disabled} onClick={() => setOpen(value => !value)}>
      {variant === "card" ? <>
        <span className="home-period-full">{text.full}</span>
        <span className="home-period-short">{text.short}</span>
        <span className="home-period-numeric">{text.numeric}</span>
      </> : onClear ? text.numeric : text.full}
    </button>
    {open && !disabled && <PickerPopover anchor={anchor} width={620} onClose={() => setOpen(false)}>
      <RangeCalendar period={period} yesterday={yesterday} maxDate={maxDate}
        onClear={onClear && (() => finish())} onChange={finish} />
    </PickerPopover>}
  </>;
}

const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const moveMonth = (date: Date, delta: number) => new Date(date.getFullYear(), date.getMonth() + delta, 1);

function RangeCalendar({ period, yesterday, maxDate = yesterday, onChange, onClear }: Pick<Props, "period" | "yesterday" | "maxDate" | "onChange" | "onClear">) {
  const [right, setRight] = useState(() => initialMonth(period.to || maxDate));
  const [start, setStart] = useState("");
  const [hover, setHover] = useState("");
  const [cursor, setCursor] = useState(period.to || maxDate);
  const active = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(true);
  const range = start ? orderedRange(start, hover || start) : period;
  const allowed = (key: string) => key <= maxDate && (!start || !!onClear || !periodError(orderedRange(start, key), maxDate));
  const left = moveMonth(right, -1);
  const firstAllowed = (month: Date) => monthCells(month).find(day => !day.other && allowed(day.key))?.key;
  const previousDay = firstAllowed(left);
  const nextDay = firstAllowed(moveMonth(right, 1));

  useLayoutEffect(() => {
    if (focusDay.current) active.current?.focus({ preventScroll: true });
    focusDay.current = false;
  }, [cursor, right]);

  function navigate(day?: string) {
    if (!day) return;
    setRight(initialMonth(day));
    setHover("");
    setCursor(day);
  }

  function choose(day: string) {
    if (start) return onChange(orderedRange(start, day));
    setStart(day);
    setHover("");
    setCursor(day);
  }

  function moveCursor(day: string, offset: number) {
    const key = shift(day, offset);
    if (!allowed(key)) return;
    const month = initialMonth(key);
    if (month < left || month > right || window.matchMedia("(max-width: 579px)").matches) {
      setRight(month);
    }
    focusDay.current = true;
    setCursor(key);
    if (start) setHover(key);
  }

  return <>
    <div className={styles.rangeMonths} onPointerLeave={() => setHover("")}>
      {[left, right].map((month, index) => (
        <div key={index}>
          <div className={styles.monthHeader}>
            <button type="button" className={styles.arrow} aria-label="Предыдущий месяц"
              disabled={!previousDay} onClick={() => navigate(previousDay)}><Chevron left /></button>
            <strong>{MONTHS[month.getMonth()]} {month.getFullYear()}</strong>
            <button type="button" className={styles.arrow} aria-label="Следующий месяц"
              disabled={!nextDay} onClick={() => navigate(nextDay)}><Chevron /></button>
          </div>
          <div className={styles.weekdays}>{WEEKDAYS.map(d => <span key={d}>{d}</span>)}</div>
          <div className={styles.days}>{monthCells(month).map(({ key, number, other }) => {
            if (other) return <span key={key} />;
            const edge = key === range.from || key === range.to;
            const inside = key >= range.from && key <= range.to;
            return <button key={key} type="button" disabled={!allowed(key)}
              ref={key === cursor ? active : undefined} tabIndex={key === cursor ? 0 : -1}
              aria-label={displayLongDate(key)} aria-pressed={inside}
              className={styles.day + (edge ? " " + styles.selected : "")}
              onPointerEnter={() => { if (start && allowed(key)) setHover(key); }}
              onKeyDown={event => {
                if (!offsets[event.key]) return;
                event.preventDefault();
                event.stopPropagation();
                moveCursor(key, offsets[event.key]);
              }}
              onClick={() => choose(key)}>{number}</button>;
          })}</div>
        </div>
      ))}
    </div>
    <div className={styles.rangeShortcuts}>
      {onClear && <button type="button" aria-pressed={!start && !period.from} onClick={onClear}>За всё время</button>}
      {quickPeriods(yesterday).map(({ label, from }) =>
        <button type="button" key={label} aria-pressed={!start && period.from === from && period.to === yesterday}
          onClick={() => onChange({ from, to: yesterday })}>{label}</button>)}
    </div>
  </>;
}
