"use client";

import { TaskLauncher } from "@/app/tasks/TaskComposer";

import MetricsStrip from "./MetricsStrip";
import ProductDetailsDialog from "./ProductDetailsDialog";
import { formatSalesNumber } from "./marketplace-sales-format";
import styles from "./MarketplaceSalesBreakdown.module.css";

export type SalesBreakdownRow = {
  key: string;
  name: string | null;
  sales: number;
  daily: number;
  cancelled: number;
  stock: number;
};

export default function MarketplaceSalesBreakdown({ by, productName, article, enot, periodDays, rows, onClose }: {
  by: "cluster" | "warehouse";
  productName: string;
  article: string;
  enot: string | null;
  periodDays: number;
  rows: SalesBreakdownRow[];
  onClose: () => void;
}) {
  const place = by === "cluster"
    ? { singular: "Кластер", plural: "Кластеры", dative: "кластерам" }
    : { singular: "Склад", plural: "Склады", dative: "складам" };
  const columns = [place.singular, `Продажи ${periodDays} дн.`, "Среднее / день", "Отмены", "Остаток", "Дней запаса"];

  return (
    <ProductDetailsDialog title={`Продажи и остатки по ${place.dative}`} subtitle={productName}
      variant="sales" onClose={onClose}
      metadata={<><small>Артикул {article || "—"}</small><small>ЕНОТ {enot || "—"}</small></>}>
      <TaskLauncher label={(by==="cluster"?"Ozon · ":"Яндекс Маркет · ")+(article||enot||productName)}
        code={(by==="cluster"?enot:article)||undefined} />
      <MetricsStrip className={styles.summary} items={[
        { label: place.plural, value: rows.length },
        { label: "Продажи", value: formatSalesNumber(rows.reduce((sum, row) => sum + row.sales, 0)) },
        { label: "Остатки", value: formatSalesNumber(rows.reduce((sum, row) => sum + row.stock, 0)) },
      ]} />
      <div className={`${styles.scroll} workspace-scrollport`} role="region" aria-label={`Данные по ${place.dative}`} tabIndex={0}>
        <table className={styles.table}>
          <thead>
            <tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.key}>
                <td>{row.name || "—"}</td>
                <td><strong>{formatSalesNumber(row.sales)}</strong></td>
                <td>{formatSalesNumber(row.daily, 2)}</td>
                <td>{formatSalesNumber(row.cancelled)}</td>
                <td><strong>{formatSalesNumber(row.stock)}</strong></td>
                <td>{formatSalesNumber(row.daily > 0 ? row.stock / row.daily : null, 1)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={columns.length} className={styles.empty}>Нет данных по {place.dative}</td></tr>}
          </tbody>
        </table>
      </div>
    </ProductDetailsDialog>
  );
}
