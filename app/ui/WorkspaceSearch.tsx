"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { canonicalWorkspacePath } from "./workspace-breadcrumb-routes";

type Destination = { href: string; label: string; group: string };

export default function WorkspaceSearch() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [currentPath, setCurrentPath] = useState("");

  function open() {
    if (!dialog.current || dialog.current.open) return;
    const entries = new Map<string, Destination>();
    document.querySelectorAll<HTMLAnchorElement>("#workspace-sidebar a[href]").forEach(link => {
      const href = link.getAttribute("href");
      const subLabel = link.querySelector(".home-ved-subnav-label");
      const label = (subLabel ?? link.querySelector(".home-workspace-label"))?.textContent?.trim()
        || link.getAttribute("aria-label")?.trim() || link.title.trim();
      const parent = link.closest(".home-ved-nav-group")?.querySelector(".home-ved-nav-parent .home-workspace-label");
      if (href?.startsWith("/") && !href.startsWith("//") && label && (!entries.has(href) || subLabel)) {
        entries.set(href, { href, label, group: parent?.textContent?.trim() ?? "" });
      }
    });
    setDestinations([...entries.values()]);
    setCurrentPath(canonicalWorkspacePath(window.location.pathname));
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
    (group + " " + label + (group === "Wildberries" ? " ВБ WB" : group === "Яндекс Маркет" ? " ЯМ YM" : "")).toLocaleLowerCase("ru").includes(word)));

  return <>
    <button ref={trigger} type="button" className="home-icon-button workspace-search-trigger" aria-label="Поиск по разделам"
      aria-description="Поиск по разделам (Ctrl+K)" aria-haspopup="dialog" onClick={open}>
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
        <button type="button" className="home-icon-button workspace-search-close" aria-label="Закрыть поиск" onClick={() => dialog.current?.close()}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </form>
      {results.length ? <ul className="workspace-search-results" aria-label="Доступные разделы">{results.map(({ href, label, group }) => {
        const current = canonicalWorkspacePath(href) === currentPath;
        return <li key={href}>
          {current ? <span className="workspace-search-current" aria-current="page" aria-disabled="true">
            <span>{label}{group !== label && group && <small className="workspace-search-current-group"> · {group}</small>}</span><small>Текущая страница</small>
          </span> : <Link href={href} onClick={() => dialog.current?.close()}>{label}{group !== label && group && <small>{group}</small>}</Link>}
        </li>;
      })}</ul> : <p role="status">Разделы не найдены.</p>}
    </dialog>
  </>;
}
