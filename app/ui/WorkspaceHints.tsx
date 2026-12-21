"use client";

import { useEffect, useRef } from "react";
import styles from "./WorkspaceHints.module.css";

// Only supplementary details (e.g. missing prices) need a visual hint.
// Plain control names and navigation labels never trigger one.
export default function WorkspaceHints() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const hint = ref.current!;
    let target: Element | null = null;
    let timer: number | undefined;
    function hide() {
      window.clearTimeout(timer);
      target = null;
      hint.hidden = true;
    }
    function show(event: PointerEvent | FocusEvent) {
      if ("pointerType" in event && event.pointerType === "touch") return;
      const item = event.target instanceof Element ? event.target.closest("[aria-description]") : null;
      if (item === target) return;
      hide();
      if (!item) return;
      target = item;
      timer = window.setTimeout(() => {
        const detail = item.getAttribute("aria-description")?.trim();
        if (!item.isConnected || !detail || item.getAttribute("aria-label")?.startsWith(detail)) return;
        if (detail === item.textContent?.trim() && item.scrollWidth <= item.clientWidth) return;
        const bounds = item.getBoundingClientRect();
        hint.textContent = detail;
        hint.hidden = false;
        const left = "clientX" in event ? event.clientX : bounds.left;
        const top = bounds.bottom + 6 + hint.offsetHeight <= window.innerHeight
          ? bounds.bottom + 6 : bounds.top - hint.offsetHeight - 6;
        hint.style.left = Math.max(8, Math.min(left, window.innerWidth - hint.offsetWidth - 8)) + "px";
        hint.style.top = Math.max(8, top) + "px";
      }, 400);
    }
    function leave(event: MouseEvent | FocusEvent) {
      if (target && !(event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) hide();
    }
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    document.addEventListener("pointerover", show, options);
    document.addEventListener("pointerout", leave, options);
    document.addEventListener("focusin", show, options);
    document.addEventListener("focusout", leave, options);
    document.addEventListener("pointerdown", hide, options);
    document.addEventListener("keydown", hide, options);
    window.addEventListener("scroll", hide, options);
    window.addEventListener("resize", hide, options);
    window.addEventListener("blur", hide, options);
    return () => { events.abort(); hide(); };
  }, []);
  return <div className={styles.hint} ref={ref} hidden aria-hidden="true" />;
}
