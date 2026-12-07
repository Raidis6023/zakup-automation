/** One source of truth for marketplace navigation and breadcrumb names. */
export const MARKETPLACES = [
  { slug: "ozon", label: "Ozon", icon: "ozon", suppliesLabel: "Поставки FBO" },
  { slug: "wildberries", label: "Wildberries", icon: "wb", suppliesLabel: "Поставки FBW" },
  { slug: "yandex-market", label: "Яндекс Маркет", icon: "ym", suppliesLabel: "Поставки FBY" },
] as const;

export type MarketplaceSlug = (typeof MARKETPLACES)[number]["slug"];
export type MarketplaceSection = "sales" | "financier" | "supplies" | "heatmap" | "repricer";
export type MarketplaceNavKey = `${MarketplaceSlug}:${MarketplaceSection}`;

export function marketplaceSections(market: MarketplaceSlug) {
  const config = MARKETPLACES.find(item => item.slug === market)!;
  return [
    { path: "sales", label: "Выгрузка продаж", icon: "sales" },
    { path: "financier", label: "Финансы", icon: "finance" },
    { path: "supplies", label: config.suppliesLabel, icon: "supply" },
    { path: "heatmap", label: "Тепловая карта", icon: "registry" },
    { path: "repricer", label: "Репрайсер", icon: "calculator" },
  ] as const;
}

export function marketplaceSectionForPath(market: MarketplaceSlug, pathname: string): MarketplaceSection | null {
  const root = "/" + market;
  if (pathname === root || pathname === root + "/") return "sales";
  if (market === "wildberries" && (pathname === root + "/fbw-supplies" || pathname.startsWith(root + "/fbw-supplies/"))) return "supplies";
  return marketplaceSections(market).find(({path}) => pathname === root + "/" + path || pathname.startsWith(root + "/" + path + "/"))?.path ?? null;
}
