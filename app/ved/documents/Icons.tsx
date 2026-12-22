import { extension, type Item } from "@/lib/ved-documents/model";

function Paw({ x, y, k }: { x: number; y: number; k: number }) {
  return (
    <g transform={"translate(" + x + " " + y + ") scale(" + k + ")"} fill="#fff0d9">
      <path d="M-10 6Q0-12 10 6Q14 15 4 13L0 12L-4 13Q-14 15-10 6Z" />
      {[
        [-12, -3],
        [-4.5, -10],
        [4.5, -10],
        [12, -3],
      ].map(([cx, cy]) => (
        <circle key={cx} cx={cx} cy={cy} r="3.8" />
      ))}
    </g>
  );
}
const types: Record<string, [string, string]> = {
  pdf: ["PDF", "#df4a44"],
  xls: ["XLS", "#16865a"],
  doc: ["DOC", "#3676d4"],
  zip: ["ZIP", "#bb7127"],
  ppt: ["PPT", "#d65327"],
  txt: ["TXT", "#67768c"],
};
export function PawIcon({ item, open = false, size = 31 }: { item?: Item; open?: boolean; size?: number }) {
  const ext = extension(item?.name ?? "");
  const [label, color] = types[
    (
      { xlsx: "xls", docx: "doc", pptx: "ppt", rar: "zip", "7z": "zip", rtf: "doc" } as Record<string, string>
    )[ext] ?? ext
  ] ?? [ext.slice(0, 3).toUpperCase(), ext === "csv" ? "#16865a" : "#8753bd"];
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      {item && item.size !== null ? (
        <>
          <rect x="9" y="8" width="42" height="53" rx="6" fill={color} />
          <rect x="15" y="4" width="39" height="51" rx="5" fill="#fff3da" />
          <rect x="13" y="8" width="43" height="51" rx="6" fill={color} />
          <rect x="13" y="8" width="5" height="51" rx="2" fill="#0002" />
          <path d="M22 11H51" stroke="#ffffff70" strokeWidth="1.8" />
          <Paw x={33} y={21} k={0.62} />
          <rect x="2" y="32" width="60" height="28" rx="6" fill={color} />
          <rect x="2" y="32" width="60" height="28" rx="6" fill="#160f16" opacity=".35" />
          <text
            x="32"
            y="54"
            fontFamily="Arial,sans-serif"
            fontWeight="700"
            fontSize="23"
            textAnchor="middle"
            fill="#fff"
          >
            {label}
          </text>
        </>
      ) : (
        <>
          <path fill="#b14f2c" d="M4 49V16Q4 10 10 10H25L32 17H53Q59 17 59 23V49Q59 55 53 55H10Q4 55 4 49Z" />
          <rect x="9" y="17" width="46" height="30" rx="4" fill="#f7ac56" />
          <rect x="12" y={open ? 13 : 20} width="41" height="29" rx="4" fill="#fff1d8" />
          <path
            fill="#f2843d"
            d={
              open
                ? "M4 50L1 34Q0 30 5 30H59Q64 30 63 34L60 51Q59 57 53 57H11Q5 57 4 50Z"
                : "M4 26L58 21Q61 21 61 26V49Q61 56 54 57H10Q4 56 4 50Z"
            }
          />
          <path fill="#ce5423" d="M6 52Q11 57 57 52Q56 57 51 57H11Q6 57 6 52Z" />
          <Paw x={34} y={open ? 43 : 39} k={open ? 0.64 : 0.77} />
        </>
      )}
    </svg>
  );
}
const paths = {
  asc: "M5 20V4m-3 3 3-3 3 3M11 6h4m-4 6h7m-7 6h10",
  desc: "M5 4v16m-3-3 3 3 3-3M11 6h10m-10 6h7m-7 6h4",
  down: "m5 8.5 7 7 7-7",
  check: "m4 12 5 5L20 6",
  open: "M11 5H4v15h15v-7M13 3h8v8M21 3 10 14",
  name: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h6",
  added: "M21 12A9 9 0 1 1 3 12a9 9 0 1 1 18 0M12 6v6l4 2",
  size: "M4 4h16v16H4zM8 4v5m4-5v3m4-3v5",
  back: "M20 12H4m7-7-7 7 7 7",
  next: "m9 6 6 6-6 6",
  prev: "m15 6-6 6 6 6",
  folder: "M3 19V5q0-1 1-1h5l3 3h8q1 0 1 1v11q0 1-1 1H4q-1 0-1-1M9 13h6m-3-3v6",
  upload: "M12 16V3m-5 5 5-5 5 5M3 15v5h18v-5",
  download: "M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.4M3 12h.4M3 19h.4",
  star: "M12 2.8 15 9l6.8.9-4.9 4.8 1.2 6.7-6.1-3.2-6.1 3.2 1.2-6.7-4.9-4.8L9 9Z",
  trash: "M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7",
  restore: "M4 4v6h6M4 10a8 8 0 1 1 1 7",
  x: "M6 6l12 12M18 6 6 18",
  edit: "m4 16 13-13 4 4-13 13-5 1Zm10-10 4 4",
  move: "M4 20V5h6l3 3h8v12zM9 14h7m-3-3 3 3-3 3",
  panel: "M3 4h18v16H3zM9 4v16",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  width: "M2 5v14M22 5v14M5 12h14m-11-3-3 3 3 3m8-6 3 3-3 3",
  fit: "M6 2h12v20H6zM9 7h6m-6 4h6m-6 4h5",
  full: "M4 10V4h6M14 4h6v6m0 4v6h-6m-4 0H4v-6",
  shrink: "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5",
};
export type Glyph = keyof typeof paths;
export function Icon({ kind, filled = false }: { kind: Glyph; filled?: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d={paths[kind]}
        fill={kind === "star" && filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
