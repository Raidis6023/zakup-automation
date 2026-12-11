"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Destination = { href: string; label: string; group: string };

export default function WorkspaceSearch() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [destinations, setDestinations] = useState<Destination[]>([]);

  function open() {
    if (!dialog.current || dialog.current.open) return;
    const entries = new Map<string, Destination>();
    document.querySelectorAll<HTMLAnchorElement>("#workspace-sidebar a[href]").forEach(link => {
      const href = link.getAttribute("href");
      const label = link.textContent?.trim() || link.getAttribute("aria-label") || "";
      const parent = link.closest(".home-ved-nav-group")?.querySelector(".home-workspace-label");
      if (href?.startsWith("/") && !href.startsWith("//") && label && !entries.has(href)) {
        entries.set(href, { href, label, group: parent?.textContent?.trim() ?? "" });
      }
    });
    setDestinations([...entries.values()]);
    setQuery("");
    dialog.current.showModal();
    field.current?.focus();
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.code === "KeyK" && !event.repeat) {
        const owner = trigger.current;
        if (!owner || owner.closest("[inert]") || dialog.current?.open || document.querySelector("dialog[open]")) return;
        event.preventDefault();
        open();
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, []);

  const words = query.toLocaleLowerCase("ru").trim().split(/\s+/).filter(Boolean);
  const results = destinations.filter(({ label, group }) => words.every(word =>
    (group + " " + label).toLocaleLowerCase("ru").includes(word))).slice(0, 12);

  return <>
    <button ref={trigger} type="button" className="home-icon-button workspace-search-trigger" aria-label="Поиск по разделам"
      title="Поиск по разделам (Ctrl+K)" aria-haspopup="dialog" onClick={open}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" />
      </svg>
    </button>
    <dialog ref={dialog} className="workspace-search-dialog" aria-label="Поиск по разделам"
      onClose={() => trigger.current?.focus()}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dialog.current?.close();
        }
      }}>
      <form className="workspace-search-dialog-form" onSubmit={event => {
        event.preventDefault();
        dialog.current?.querySelector<HTMLAnchorElement>("a")?.click();
      }}>
        <input ref={field} type="search" className="workspace-search-field" aria-label="Найти раздел"
          value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" className="home-icon-button" aria-label="Закрыть поиск" onClick={() => dialog.current?.close()}>×</button>
      </form>
      {results.length ? <ul>{results.map(({ href, label, group }) => <li key={href}>
        <Link href={href} onClick={() => dialog.current?.close()}>{label}{group !== label && group && <small>{group}</small>}</Link>
      </li>)}</ul> : <p role="status">Разделы не найдены.</p>}
    </dialog>
  </>;
}
