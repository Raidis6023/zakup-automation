"use client";

import type { ReactNode } from "react";
import { useWorkspaceDisclosure } from "../../ui/useWorkspaceDisclosure";

const panels = {
  summary: { title: "Результаты по артикулам", icon: "M4 19V13M9 19V10M14 19V7M19 19V4M4 9l5-3 4 1.5L20 3M17 3h3v3" },
  metrics: { title: "Динамика показателей", icon: "M3 4v16h18M6 15l5-6 4 3 6-8" },
  structure: { title: "Структура затрат и результата", icon: "M4 4h16v16H4zM4 10h16M4 15h16M10 4v16M15 4v16" },
  products: { title: "Детализация по товарам", icon: "M3 4h18v16H3zM3 9h18M3 14h18M9 9v11" },
};

type Props = {
  kind: keyof typeof panels;
  id?: string;
  actions?: ReactNode;
  children: ReactNode;
};

export default function FinancePanel({ kind, id, actions, children }: Props) {
  const { expanded, contentId, toggle } = useWorkspaceDisclosure(true);
  const { title, icon } = panels[kind];
  return <section id={id} className="ozf-panel ozf-financial-summary ozf-results-disclosure" data-panel={kind}>
    <div className="ozf-results-header">
      <h2>
        <button className="ozf-results-toggle" type="button" aria-expanded={expanded} aria-controls={contentId} onClick={toggle}>
          <span className="ozf-results-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d={icon}/>
            </svg>
          </span>
          <span>{title}</span>
          <svg className="ozf-results-chevron" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="m4 6 4 4 4-4"/>
          </svg>
        </button>
      </h2>
      {actions && <div className="ozf-report-actions">{actions}</div>}
    </div>
    <div className="ozf-results-body" id={contentId} hidden={!expanded}>{children}</div>
  </section>;
}

type ChartProps = {
  stacked: boolean;
  onSwitch: (stacked: boolean) => void;
  series: readonly { key: string; label: string; color: string }[];
  controls?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
};

export function ChartSwitch({ stacked, onSwitch }: Pick<ChartProps, "stacked" | "onSwitch">) {
  return <div className="bi-switches" role="group" aria-label="Вид графика">
    <button type="button" aria-pressed={!stacked} onClick={() => onSwitch(false)}>Показатели</button>
    <button type="button" aria-pressed={stacked} onClick={() => onSwitch(true)}>Структура, %</button>
  </div>;
}

export function FinanceChartPanel({ stacked, onSwitch, series, controls, note, children }: ChartProps) {
  return <FinancePanel kind={stacked ? "structure" : "metrics"}>
    <div className="ozf-chart-controls">
      <ChartSwitch stacked={stacked} onSwitch={onSwitch}/>
      {!stacked && controls}
    </div>
    <div className="ozf-chart-caption">
      <div className="ozf-chart-note">{note ?? (stacked ? "Доли затрат и прибыли по дням" : "Значения по дням")}</div>
      <div className="bi-legend">{series.map(s =>
        <span key={s.key}><i style={{ background: s.color }} aria-hidden="true"/>{s.label}</span>
      )}</div>
    </div>
    {children}
  </FinancePanel>;
}
