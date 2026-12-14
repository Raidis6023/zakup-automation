import Link from "next/link";
import { MARKET_NAMES, MODELS, type Marketplace, type ModelKey } from "@/lib/unit-economics/model-config";

const sections = [
  ["overview", "/unit-economics", "К юнит-экономике"],
  ["commissions", "/unit-economics/commissions", "Комиссии"],
  ["logistics", "/unit-economics/logistics", "Логистика и тарифы"],
] as const;

export function UnitEconomicsSections({ current }: { current: typeof sections[number][0] }) {
  return (
    <nav className="unit-sections" aria-label="Разделы юнит-экономики">
      {sections.map(([key, href, label]) => (
        <Link key={key} href={href} className="unit-button"
          aria-current={key === current ? "page" : undefined}>{label}</Link>
      ))}
    </nav>
  );
}

const markets = ["ozon", "wb", "ym"] as const;
export const salesModels: Record<Marketplace, readonly ModelKey[]> = {
  ozon: ["ozon-fbo", "ozon-fbs"],
  wb: ["wb-fbw", "wb-fbs"],
  ym: ["ym-fby", "ym-fbs"],
};

export function UnitEconomicsFilters({ market, onMarket, models }: {
  market: Marketplace;
  onMarket: (market: Marketplace) => void;
  models?: { current: ModelKey; onChange: (model: ModelKey) => void };
}) {
  return (
    <div className="unit-market-models">
      <div className="unit-filter-group" role="group" aria-label="Маркетплейс">
        <span>Маркетплейс</span>
        <div className="unit-market-tabs">
          {markets.map(key => (
            <button type="button" key={key} className={key === market ? "active" : ""}
              aria-pressed={key === market} onClick={() => onMarket(key)}>{MARKET_NAMES[key]}</button>
          ))}
        </div>
      </div>
      {models && (
        <div className="unit-filter-group" role="group" aria-label="Модель продаж">
          <span>Модель продаж</span>
          <div className="unit-model-tabs">
            {salesModels[market].map(key => (
              <button type="button" key={key} className={key === models.current ? "active" : ""}
                aria-pressed={key === models.current} onClick={() => models.onChange(key)}>{MODELS[key].label}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
