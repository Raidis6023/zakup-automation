import type { BreadcrumbItem } from "./Breadcrumbs";
import { MARKETPLACES, marketplaceSections, canonicalMarketplacePath, publicMarketplacePath } from "./marketplace-navigation";

type RouteSpec = {
  label: string;
  shortLabel?: string;
  parent?: string;
};

/**
 * Explicit display names and true parent links for existing Workspace pages.
 * New routes automatically receive a breadcrumb through the fallback below.
 */
const routes: Record<string, RouteSpec> = {
  "/sku-list": { label: "Список артикулов" },
  "/zakup": { label: "Закуп" },
  "/stocks": { label: "Остатки", parent: "/zakup" },
  "/stock-import": { label: "Загрузка АВЕДЭКС", parent: "/stocks" },
  "/responsible-storage-import": {
    label: "Ответственное хранение", shortLabel: "ОХ", parent: "/stocks",
  },
  "/logistics-import": {
    label: "Импорт логистики", shortLabel: "Габариты", parent: "/zakup",
  },
  "/orders": { label: "Заказы" },
  "/commercial-offers": { label: "Коммерческие предложения" },
  "/registry": { label: "Реестр товаров и расчётов" },
  "/registry/calculator": { label: "Калькулятор ВЭД", parent: "/registry" },
  "/documents": { label: "Документы" },
  "/references": { label: "Справочники ВЭД" },
  "/unit-economics": { label: "Юнит-экономика" },
  "/unit-economics/commissions": { label: "Комиссии", parent: "/unit-economics" },
  "/unit-economics/logistics": { label: "Логистика и тарифы", parent: "/unit-economics" },
  ...Object.fromEntries(MARKETPLACES.flatMap(({ slug, label }) => {
    const parent = "/" + slug;
    return [
      [parent, { label, ...(slug === "wildberries" ? {shortLabel:"WB"} : slug === "yandex-market" ? {shortLabel:"ЯМ"} : {}) }],
      ...marketplaceSections(slug).map(section => [parent + "/" + section.path, { label: section.label }]),
    ];
  })),
  "/ozon/ab-test": { label: "А/Б тест" },
  "/wildberries/ab-test": { label: "А/Б тест" },
  "/yandex-market/ab-test": { label: "А/Б тест" },
  "/ozon/financier/settings": { label: "Настройки финансиста", parent: "/ozon/financier" },
  "/wildberries/fbw-supplies": { label: "Формирование поставок", parent: "/wildberries/supplies" },
  "/messenger": { label: "Мессенджер" },
  "/tasks": { label: "Задачи" },
  "/profile": { label: "Профиль" },
  "/settings": { label: "Настройки" },
  "/settings/chat-background": { label: "Фон чата", parent: "/settings" },
  "/admin": { label: "Администрирование" },
  "/admin/users": { label: "Сотрудники", parent: "/admin" },
  "/admin/api": { label: "API", parent: "/admin" },
  "/admin/scheduler": { label: "Ежедневные выгрузки", parent: "/admin" },
  "/admin/scheduler/sales-history": { label: "История продаж", parent: "/admin/scheduler" },
  "/admin/tasks": { label: "Задачи", parent: "/admin" },
  "/admin/logs": { label: "История логов", parent: "/admin" },
};

const segmentLabels: Record<string, string> = {
  "calculator": "Калькулятор ВЭД",
  "financier": "Финансы",
  "sales": "Выгрузка продаж",
  "supplies": "Поставки",
  "heatmap": "Тепловая карта",
  "repricer": "Репрайсер",
  "settings": "Настройки",
  "fbw-supplies": "Формирование поставок",
  "commissions": "Комиссии",
  "logistics": "Логистика и тарифы",
  "stock-import": "Загрузка АВЕДЭКС",
  "responsible-storage-import": "Ответственное хранение",
  "logistics-import": "Импорт логистики",
  "commercial-offers": "Коммерческие предложения",
  "registry": "Реестр товаров и расчётов",
  "references": "Справочники ВЭД",
  "documents": "Документы",
  "orders": "Заказы",
  "sku-list": "Список артикулов",
  "unit-economics": "Юнит-экономика",
  "wildberries": "Wildberries",
  "yandex-market": "Яндекс Маркет",
  "ozon": "Ozon",
  "admin": "Администрирование",
  "users": "Сотрудники",
  "api": "API",
  "scheduler": "Планировщик",
  "tasks": "Задачи",
  "logs": "История логов",
  "profile": "Профиль",
  "stocks": "Остатки",
  "zakup": "Закуп",
  "ved": "ВЭД",
};

function displaySegment(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep a readable fallback for malformed URLs.
  }
  const normalized = decoded.toLowerCase();
  if (segmentLabels[normalized]) return segmentLabels[normalized];

  const readable = decoded.replace(/[-_]+/g, " ").replace(/^./, letter => letter.toUpperCase());
  // New Latin route slugs must be registered above instead of leaking English
  // technical names into the Russian navigation.
  if (/^[a-z0-9_-]+$/i.test(decoded) && /[a-z]/i.test(decoded)) return "Раздел";
  return readable;
}

function getFallback(pathname: string): RouteSpec {
  const parts = pathname.split("/").filter(Boolean);
  // Link only to an explicitly registered parent; never invent a broken route.
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const candidate = "/" + parts.slice(0, i).join("/");
    if (routes[candidate]) {
      return { label: displaySegment(parts.at(-1) ?? "Раздел"), parent: candidate };
    }
  }
  const label = parts.length === 1
    ? displaySegment(parts[0])
    : parts.map(displaySegment).join(" / ");
  return { label };
}

export function canonicalWorkspacePath(pathname: string): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/ved" || path === "/ved-orders") return "/orders";
  if (path.startsWith("/ved-orders/")) return "/orders" + path.slice("/ved-orders".length);
  if (path.startsWith("/ved/")) return path.slice("/ved".length);
  return canonicalMarketplacePath(path);
}

export function workspaceBreadcrumbs(
  pathname: string,
  vedOrderSource: "zakup" | "ved" | null = null,
): BreadcrumbItem[] {
  const path = canonicalWorkspacePath(pathname);
  if (path === "/") return [];

  // Administrative breadcrumbs have their own home destination. The generic
  // Workspace home ("/") belongs to role-based work mode and must not leak
  // into the administrator's navigation.
  if (path === "/admin") {
    return [{ label: "Главная", href: "/admin" }];
  }
  if (path.startsWith("/admin/")) {
    const chain: BreadcrumbItem[] = [{ label: "Главная", href: "/admin" }];
    let current = path;
    const seen = new Set<string>();
    const parents: BreadcrumbItem[] = [];
    while (current !== "/admin" && current !== "/" && !seen.has(current)) {
      seen.add(current);
      const entry = routes[current] ?? getFallback(current);
      parents.unshift({
        label: entry.label,
        href: publicMarketplacePath(current),
        ...(entry.shortLabel ? { shortLabel: entry.shortLabel } : {}),
      });
      current = entry.parent ?? "/admin";
    }
    return [...chain, ...parents];
  }

  // A VED order detail belongs to Orders, except when opened from Procurement.
  // Never display the VED group as a separate breadcrumb level.
  if (path.startsWith("/orders/")) {
    const parent = vedOrderSource === "zakup" ? "/zakup" : "/orders";
    return [
      { label: "Главная", href: "/" },
      { label: routes[parent].label, href: parent },
      { label: "Заказ в Китай", href: path },
    ];
  }

  const chain: BreadcrumbItem[] = [{ label: "Главная", href: "/" }];
  let current = path;
  const seen = new Set<string>();
  const parents: BreadcrumbItem[] = [];
  while (current !== "/" && !seen.has(current)) {
    seen.add(current);
    const entry = routes[current] ?? getFallback(current);
    parents.unshift({
      label: entry.label,
      href: publicMarketplacePath(current),
      ...(entry.shortLabel ? { shortLabel: entry.shortLabel } : {}),
    });
    current = entry.parent ?? "/";
  }
  return [...chain, ...parents];
}
