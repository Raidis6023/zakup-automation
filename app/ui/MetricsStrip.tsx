import type { ReactNode } from "react";
import styles from "./MetricsStrip.module.css";

export default function MetricsStrip({ items, className = "" }: {
  items: ReadonlyArray<{ label: string; value: ReactNode }>;
  className?: string;
}) {
  return <dl className={`${styles.summary} ${className}`}>
    {items.map(({label,value}) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}
