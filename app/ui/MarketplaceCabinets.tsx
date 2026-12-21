import styles from "./MarketplaceCabinets.module.css";

const markets = { ozon: "Ozon", wildberries: "Wildberries" } as const;

// Only HomeUyut is connected. Enable Avedex independently per marketplace
// once its APIs, access checks and report isolation are ready (docs/marketplace-cabinets.md).
export default function MarketplaceCabinets({ market }: { market: keyof typeof markets }) {
  const label = markets[market];
  return (
    <div className={styles.group} role="group" aria-label={`Кабинет ${label}`} data-market-cabinets={market}>
      <button type="button" aria-pressed="true">ХоумУют</button>
      <button type="button" disabled aria-pressed="false"
        aria-description={`Кабинет «Аведэкс» на ${label} пока не подключён`}>Аведэкс</button>
    </div>
  );
}
