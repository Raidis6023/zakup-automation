import Link from "next/link";

export default function CoverTabs({ market, active = false }: { market: string; active?: boolean }) {
  const tab = "rounded-md border border-current/20 px-3 py-2";
  const selected = " bg-current/10 font-semibold";
  return (
    <nav className="my-4 flex flex-wrap gap-2" aria-label="Разделы площадки">
      <Link href={`/${market}`} className={tab + (active ? "" : selected)}
        aria-current={active ? undefined : "page"}>Обзор</Link>
      <Link href={`/${market}/ab-test`} className={tab + (active ? selected : "")}
        aria-current={active ? "page" : undefined}>А/Б тест</Link>
    </nav>
  );
}
