/** One source of truth for marketplace navigation and breadcrumb names. */
export const MARKETPLACES = [
  { slug: "ozon", routeCode: "1", label: "Ozon", icon: "ozon", suppliesLabel: "Поставки FBO" },
  { slug: "wildberries", routeCode: "2", label: "Wildberries", icon: "wb", suppliesLabel: "Поставки FBW" },
  { slug: "yandex-market", routeCode: "3", label: "Яндекс Маркет", icon: "ym", suppliesLabel: "Поставки FBY" },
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

/** Public paths use the section followed by the marketplace slug. */
export function marketplaceHref(market: MarketplaceSlug, section: MarketplaceSection | "ab-test"): string {
  return "/" + section + "/" + market;
}

/** Keep the former numeric public paths as exact bookmark redirects. */
function marketplaceRoute(market: MarketplaceSlug, section: MarketplaceSection | "ab-test", internalPath: string, suffix = "") {
  const { routeCode } = MARKETPLACES.find(item => item.slug === market)!;
  return {
    internalPath,
    publicPath: marketplaceHref(market, section) + suffix,
    legacyPath: "/" + section + "/" + routeCode + suffix,
  };
}

export const MARKETPLACE_PAGE_ROUTES = [
  ...MARKETPLACES.flatMap(({ slug }) => [
    ...marketplaceSections(slug).map(({ path }) => marketplaceRoute(slug, path, "/" + slug + "/" + path)),
    marketplaceRoute(slug, "ab-test", "/" + slug + "/ab-test"),
  ]),
  marketplaceRoute("ozon", "financier", "/ozon/financier/settings", "/settings"),
  marketplaceRoute("wildberries", "supplies", "/wildberries/fbw-supplies", "/create"),
] as const;

/** Normalize named, legacy numeric and internal address formats to the existing internal route identity.
 * This keeps menu selection, accent theme and breadcrumb lookup identical,
 * including on the server when Next.js renders a rewritten destination.
 */
export function canonicalMarketplacePath(pathname: string): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  const alias = MARKETPLACE_PAGE_ROUTES.find(route => route.publicPath === path || route.legacyPath === path);
  if (alias) return alias.internalPath;
  const root = MARKETPLACES.find(({ slug }) => path === "/" + slug);
  return root ? path + "/sales" : path;
}

export function publicMarketplacePath(pathname: string): string {
  const internal = canonicalMarketplacePath(pathname);
  return MARKETPLACE_PAGE_ROUTES.find(route => route.internalPath === internal)?.publicPath ?? pathname;
}

export function marketplaceSectionForPath(market: MarketplaceSlug, pathname: string): MarketplaceSection | null {
  pathname = canonicalMarketplacePath(pathname);
  const root = "/" + market;
  if (pathname === root || pathname === root + "/") return "sales";
  if (market === "wildberries" && (pathname === root + "/fbw-supplies" || pathname.startsWith(root + "/fbw-supplies/"))) return "supplies";
  return marketplaceSections(market).find(({path}) => pathname === root + "/" + path || pathname.startsWith(root + "/" + path + "/"))?.path ?? null;
}
