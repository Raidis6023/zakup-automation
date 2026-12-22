import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { Item } from "@/lib/ved-documents/model";
import { Icon } from "./Icons";
import s from "./drive.module.css";

export type MenuTarget =
  | { kind: "sort"; anchor: HTMLButtonElement }
  | { kind: "item"; anchor: HTMLButtonElement; item: Item; x: number; y: number };

export const sortLabels = { name: "По названию", added: "По дате добавления", size: "По размеру" };
export type SortKey = keyof typeof sortLabels;

export function SortOptions({ sort, direction, onSort, onDirection }: {
  sort: SortKey;
  direction: number;
  onSort: (key: SortKey) => void;
  onDirection: (value: number) => void;
}) {
  return (
    <>
      {(["name", "added", "size"] as const).map((key) => (
        <button key={key} role="menuitemradio" aria-checked={sort === key} onClick={() => onSort(key)}>
          <Icon kind={key} />
          {sortLabels[key]}
          {sort === key && <Icon kind="check" />}
        </button>
      ))}
      <hr />
      {[1, -1].map((value) => (
        <button key={value} role="menuitemradio" aria-checked={direction === value}
          onClick={() => onDirection(value)}>
          <Icon kind={value === 1 ? "asc" : "desc"} />
          {value === 1 ? "По возрастанию" : "По убыванию"}
          {direction === value && <Icon kind="check" />}
        </button>
      ))}
    </>
  );
}

export function DriveMenu({ target, dismiss, children }: {
  target: MenuTarget;
  dismiss: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const { anchor } = target;
    el.showPopover?.();
    const rect = anchor.getBoundingClientRect();
    const left = target.kind === "item" ? target.x : rect.left;
    const top = target.kind === "item" ? target.y : rect.bottom + 6;
    const above = target.kind === "item" ? target.y : rect.top - 6;
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = left + w > width - 8 && target.kind === "item" ? left - w : left;
    const y = top + h > height - 8 ? above - h : top;
    el.style.left = Math.max(8, Math.min(x, width - w - 8)) + "px";
    el.style.top = Math.max(8, Math.min(y, height - h - 8)) + "px";
    const first = el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>("button:enabled, a");
    first?.focus({ preventScroll: true });

    function outside(event: Event) {
      if (event.target instanceof Node && el.contains(event.target)) return;
      if (target.kind === "sort" && event.target instanceof Node && anchor.contains(event.target)) return;
      dismiss();
    }
    function scroll(event: Event) {
      if (!(event.target instanceof Node && el.contains(event.target))) dismiss();
    }
    // A long press can otherwise synthesize a click on the file after opening the menu.
    function endPress(event: TouchEvent) {
      if (event.cancelable && event.target instanceof Node && anchor.parentElement?.contains(event.target)) {
        event.preventDefault();
      }
    }
    if (target.kind === "item") document.addEventListener("touchend", endPress, { passive: false });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("touchend", endPress);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [target, dismiss]);

  return (
    <div
      ref={ref}
      popover="manual"
      role="menu"
      aria-label={target.kind === "sort" ? "Сортировка" : "Действия · " + target.item.name}
      className={target.kind === "sort" ? s.sortMenu : s.itemMenu}
      onClick={(event) => {
        if ((event.target as Element).closest("button, a")) {
          dismiss();
          if (target.kind === "sort") target.anchor.focus({ preventScroll: true });
        }
      }}
      onKeyDown={(event) => {
        const { key } = event;
        if (key === "Escape" || key === "Tab") {
          dismiss();
          target.anchor.focus({ preventScroll: true });
          if (key === "Escape") event.preventDefault();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
        event.preventDefault();
        const entries = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, a"));
        const i = entries.indexOf(document.activeElement as HTMLElement);
        const next = key === "Home" ? 0 : key === "End" ? entries.length - 1 :
          (i + entries.length + (key === "ArrowDown" ? 1 : -1)) % entries.length;
        entries[next]?.focus();
      }}
    >
      {children}
    </div>
  );
}
