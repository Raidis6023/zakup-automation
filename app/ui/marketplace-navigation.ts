/** One source of truth for marketplace navigation and breadcrumb names. */
export const MARKETPLACES = [
  { slug: "ozon", legacyRouteCode: "1", label: "Ozon", icon: "ozon", suppliesLabel: "Поставки FBO" },
  { slug: "wildberries", legacyRouteCode: "2", label: "Wildberries", icon: "wb", suppliesLabel: "Поставки FBW" },
  { slug: "yandex-market", legacyRouteCode: "3", label: "Яндекс Маркет", icon: "ym", suppliesLabel: "Поставки FBY" },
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

/** Named routes remain the public, canonical page addresses. */
export function marketplaceHref(market: MarketplaceSlug, section: MarketplaceSection | "ab-test"): string {
  return "/" + market + "/" + section;
}

/** Compatibility with the briefly published numeric addresses only.
 * Do not use these aliases for new links. No rewrite is required. */
export const MARKETPLACE_LEGACY_ROUTES = [
  ...MARKETPLACES.flatMap(({ slug, legacyRouteCode }) => [
    ...marketplaceSections(slug).map(({ path }) => ({
      legacyPath: "/" + path + "/" + legacyRouteCode,
      canonicalPath: marketplaceHref(slug, path),
    })),
    { legacyPath: "/ab-test/" + legacyRouteCode, canonicalPath: marketplaceHref(slug, "ab-test") },
  ]),
  { legacyPath: "/financier/1/settings", canonicalPath: "/ozon/financier/settings" },
  { legacyPath: "/supplies/2/create", canonicalPath: "/wildberries/fbw-supplies" },
] as const;

export function canonicalMarketplacePath(pathname: string): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  const alias = MARKETPLACE_LEGACY_ROUTES.find(route => route.legacyPath === path);
  if (alias) return alias.canonicalPath;
  const root = MARKETPLACES.find(({ slug }) => path === "/" + slug);
  return root ? marketplaceHref(root.slug, "sales") : path;
}

export function publicMarketplacePath(pathname: string): string {
  return canonicalMarketplacePath(pathname);
}

export function marketplaceSectionForPath(market: MarketplaceSlug, pathname: string): MarketplaceSection | null {
  pathname = canonicalMarketplacePath(pathname);
  const root = "/" + market;
  if (pathname === root || pathname === root + "/") return "sales";
  if (market === "wildberries" && (pathname === root + "/fbw-supplies" || pathname.startsWith(root + "/fbw-supplies/"))) return "supplies";
  return marketplaceSections(market).find(({path}) => pathname === root + "/" + path || pathname.startsWith(root + "/" + path + "/"))?.path ?? null;
}
