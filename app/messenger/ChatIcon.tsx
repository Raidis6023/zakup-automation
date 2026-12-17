const icons = {
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  invite: "M4 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M20 8v6m-3-3h6",
  exit: "M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5",
  clear: "M3 18h8l10-10-5-5L3 16zm4-6 5 5m2 3h7",
  poll: "M5 20V9m7 11V4m7 16v-7",
  send: "m3 3 18 9-18 9 3-9zm3 9h14",
  close: "m6 6 12 12M6 18 18 6",
  back: "M4 12h16M11 5l-7 7 7 7",
  filters: "M4 7h4m4 0h8M4 17h8m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm4 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  camera: "M3 9a2 2 0 0 1 2-2h2l2-3h6l2 3h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  reply: "M10 5 3 11l7 6v-4c5 0 8 1 11 6-1-7-5-10-11-10z",
  forward: "m14 5 7 6-7 6v-4c-5 0-8 1-11 6 1-7 5-10 11-10z",
  chat: "M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-5 3v-3a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm2 7h.01M12 11h.01M16 11h.01",
  unread: "M13 4H6a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3v3l5-3h7a3 3 0 0 0 3-3v-4M22 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  saved: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4z",
  notes: "M14 4H5v16h14V10M10 14l1-4 8-8 3 3-8 8-4 1Z",
  folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm0 4h18",
  channel: "M4 9h5l10-5v16L9 15H4zM7 15l1 5h3l-1-5M9 9v6",
  search: "M21 21l-5-5m2-6a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z",
  threads: "M15 12H8l-4 3V4h13v5M10 15v3h6l4 3V12h-1",
  copy: "M8 8h12v13H8zM16 5V3H4v13h1",
  link: "m10 14 4-4M9 9l-4 4a4 4 0 0 0 6 6l4-4M15 15l4-4a4 4 0 0 0-6-6L9 9",
  task: "M10 4H4v16h16V10M9 10l3 3 9-10",
  check: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6",
  report: "M10 4 2 18q-1 2 2 2h16q3 0 2-2L14 4q-2-3-4 0zm2 5v4m0 3h.01",
  pin: "M8 3h8l-1 6 4 5H5l4-5zm4 11v7",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6l4 2",
  trash: "M3 6h18M9 6V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  smile: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 14q4 5 8 0m-7-4h.01m6 0h.01",
  down: "m6 9 6 6 6-6",
  bell: "M5 10a7 7 0 0 1 14 0l2 7H3zm5 10q2 2 4 0",
  mute: "M3 3l18 18M8 5q5-5 10 1l2 9M5 9l-2 8h13m-6 3h4",
  expand: "M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5",
  collapse: "m14 6-6 6 6 6",
  archive: "M3 4h18v5H3zm2 5v11h14V9m-9 4h4",
};
export type Glyph = keyof typeof icons | "more";
export function ChatIcon({ name }: { name: Glyph }) {
  if (name === "more") {
    return <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="4.5" r="2.1" />
      <circle cx="12" cy="12" r="2.1" />
      <circle cx="12" cy="19.5" r="2.1" />
    </svg>;
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}
