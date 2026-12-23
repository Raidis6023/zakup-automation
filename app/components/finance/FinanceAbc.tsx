"use client";

import { useFinanceState } from "./finance-view";

export function useAbcColumn(sortKey: string, resetSort: () => void) {
  const [showAbc, setShowAbc] = useFinanceState("abc", false);
  function toggleAbc() {
    if (showAbc && sortKey === "abc") resetSort();
    setShowAbc(!showAbc);
  }
  return [showAbc, toggleAbc] as const;
}

export function AbcToggle({ pressed, onToggle }: { pressed: boolean; onToggle: () => void }) {
  return <button type="button" className="ozf-btn finance-abc-toggle" aria-pressed={pressed}
    onClick={onToggle}>ABC-анализ</button>;
}

export function AbcRank({ value }: { value?: string | number | null }) {
  if (value !== "A" && value !== "B" && value !== "C") return "—";
  return <span className="finance-abc-rank" data-rank={value}>{value}</span>;
}
