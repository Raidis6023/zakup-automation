"use client";

import { useSyncExternalStore } from "react";
import { getActiveHomeHoliday } from "./home-holidays";
import styles from "./HomeHoliday.module.css";

function subscribeToCalendar(onChange: () => void) {
  let timer: number;

  function schedule() {
    timer = window.setTimeout(() => {
      onChange();
      schedule();
    }, 60_000 - (Date.now() % 60_000));
  }

  schedule();
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
  };
}

export default function HomeHoliday() {
  const holiday = useSyncExternalStore(subscribeToCalendar, getActiveHomeHoliday, () => null);
  if (!holiday) return null;

  return (
    <aside className={styles.banner} data-holiday={holiday.id} aria-label={holiday.title}>
      <span className={styles.symbol} aria-hidden="true">{holiday.symbol}</span>
      <div>
        <strong className={styles.title}>{holiday.title}</strong>
        <span className={styles.caption}>{holiday.caption}</span>
      </div>
    </aside>
  );
}
