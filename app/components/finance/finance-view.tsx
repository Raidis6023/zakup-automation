"use client";

import { createContext, useContext, useEffect, useEffectEvent, useState, type ReactNode } from "react";

// One completed report per marketplace, in this tab only. The server checks
// access and supplies a new scope when the login session changes.
type View = { scope: string; fields: Map<string, unknown> };
const views = new Map<string, View>();
const FinanceContext = createContext<View | null>(null);

export function clearFinanceViews() {
  views.clear();
}

export default function FinanceView({ market, scope, children }: {
  market: string;
  scope: string;
  children: ReactNode;
}) {
  const [view] = useState<View>(() => {
    const saved = views.get(market);
    return saved?.scope === scope ? saved : { scope, fields: new Map() };
  });
  useEffect(() => {
    views.set(market, view);
  }, [market, view]);
  return <FinanceContext.Provider value={view}>{children}</FinanceContext.Provider>;
}

export function useFinanceScope() {
  return useContext(FinanceContext)?.scope ?? "";
}

// Only committed values are remembered. Transient loading, error and editing
// state stays local, as do charts inside individual article rows (null key).
export function useFinanceState<T>(key: string | null, initial: T) {
  const view = useContext(FinanceContext);
  const [value, setValue] = useState<T>(() =>
    key && view?.fields.has(key) ? view.fields.get(key) as T : initial
  );
  useEffect(() => {
    if (key) view?.fields.set(key, value);
  }, [view, key, value]);
  return [value, setValue] as const;
}

export function useInitialReport(hasReport: boolean, load: () => Promise<void>) {
  const read = useEffectEvent(() => {
    if (!hasReport) void load();
  });
  useEffect(() => {
    const timer = window.setTimeout(() => read(), 0);
    return () => window.clearTimeout(timer);
  }, []);
}
