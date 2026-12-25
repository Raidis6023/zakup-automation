"use client";

import Link from "next/link";
import { useState } from "react";

const shortcuts = [
  { href: "/tasks", label: "Создать задачу", path: "M9 5H5v16h14V5h-4M9 3h6v4H9zM9 14h6m-3-3v6" },
  { href: "/messenger", label: "Написать сообщение", path: "M20 12v5a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 2-2h6M10 14l1-4 8-8 3 3-8 8z" },
];

export default function QuickAccess() {
  const [open, setOpen] = useState(false);
  return <div className="home-ved-nav-group" onKeyDown={event => {
    if (event.key === "Escape") {
      setOpen(false);
      event.currentTarget.querySelector("button")?.focus();
    }
  }}>
    <div className="home-ved-nav-parent">
      <button type="button" className="home-workspace-link home-workspace-link--utility"
        aria-label="Быстрый доступ" aria-expanded={open} aria-controls="quick-access-links"
        data-sidebar-disclosure={open} onClick={() => setOpen(value => !value)}>
        <span className="home-workspace-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M4 9C-1 5 5 0 9 5m6 0c4-5 10 0 5 4M12 4.5c-6 0-10 5-10 10s6 7 10 7 10-2 10-7-4-10-10-10Z"/>
            <g fill="currentColor" stroke="none">
              <ellipse cx="7.8" cy="12.5" rx="2.4" ry="3.2" transform="rotate(32 7.8 12.5)"/>
              <ellipse cx="16.2" cy="12.5" rx="2.4" ry="3.2" transform="rotate(-32 16.2 12.5)"/>
              <path d="M10 16q2-1 4 0-2 4-4 0"/>
            </g>
          </svg>
        </span>
        <span className="home-workspace-label">Быстрый доступ</span>
        <span className="home-ved-nav-toggle home-marketplace-chevron" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
        </span>
      </button>
    </div>
    <div id="quick-access-links" className={open ? "home-ved-subnav" : "home-ved-subnav home-ved-subnav--hidden"}>
      {shortcuts.map(({href,label,path}) => <Link key={href} href={href} prefetch={false}
        className="home-ved-subnav-link" title="Открыть в рабочем режиме">
        <span className="home-ved-subnav-icon home-brand-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={path}/></svg>
        </span>
        <span className="home-ved-subnav-label">{label}</span>
      </Link>)}
    </div>
  </div>;
}
