"use client";

import QuickAccess from "./QuickAccess";
import TableColumns from "./ui/TableColumns";
import Link
  from "next/link";

import {
  usePathname,
} from "next/navigation";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type {
  MouseEvent,
  ReactNode,
} from "react";

import HomeHeaderActions
  from "./HomeHeaderActions";

import {
  HomeTasksIcon,
} from "./HomeHeaderIcons";

import { MessengerToast, useMessengerNotifications } from "./messenger/notifications";
import messengerStyles from "./messenger/messenger.module.css";



import Breadcrumbs from "./ui/Breadcrumbs";
import { canonicalWorkspacePath, procurementSection, workspaceBreadcrumbs, workspaceTabTitle } from "./ui/workspace-breadcrumb-routes";

import WorkspaceCompanyLogo
  from "./WorkspaceCompanyLogo";

import { useWork } from "./WorkAccess";
import { pageAllowed } from "@/lib/workspace/policy";
import { useSandbox, EnvironmentSwitch, SandboxToolbar, SandboxHeader } from "./sandbox/session";
import { previewHref, visibleInPreview } from "./sandbox/preview";
import EmeraldSidebarIcon from "./EmeraldSidebarIcon";
import { MARKETPLACES, marketplaceSections, marketplaceSectionForPath, marketplaceHref, type MarketplaceNavKey, type MarketplaceSlug } from "./ui/marketplace-navigation";

import "./home.css";
import "./workspace-shell.css";
import "./sidebar-collapse.css";
import "./sidebar-visuals.css";
import "./workspace-reference-shell.css";
import "./workspace-reference-components.css";
import "./workspace-theme-polish.css";
import "./sidebar-emerald.css";
import "./ved-nav.css";
import "./home-champagne-theme.css";
import "./workspace-unified-champagne.css";
import "./workspace-unified-tables.css";
import "./ui/marketplace-sales.css";
import "./ui/sidebar-scroll.css";
import { bindSidebarScroll } from "./ui/sidebar-scroll";
import { beginSidebarMotion, SIDEBAR_COLLAPSED_KEY } from "./ui/sidebar-motion";


// ============================================================
// ИКОНКИ
// ============================================================

function AdminEmployeesIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="9" cy="7.5" r="3.3" />
      <path d="M3.5 20v-1.4a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4V20" />
      <path d="M16 4.5a3.2 3.2 0 0 1 0 6.1" />
      <path d="M17 14.7a4 4 0 0 1 3.5 4V20" />
    </svg>
  );
}


function HistoryLogIcon() {

  return (

    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
    >

      <path
        d="
          M5.3 7.2
          A8.2 8.2 0 1 1
          4.1 14.8
        "
      />


      <path
        d="
          M5.3 7.2
          H2.8
          V4.7
        "
      />


      <path
        d="
          M12 7.4
          V12
          L15.3 14
        "
      />

    </svg>

  );

}


// ============================================================
// ТИПЫ
// ============================================================

type WorkspaceShellProps = {
  children: ReactNode;
  module?: boolean;
};


type WorkspaceNavKey =
  | "admin-users"
  | "admin-tasks"
  | "admin-logs"
  | "admin-usage"
  | "admin-api"
  | "admin-daily-exports"
  | "admin-scheduler"
  | "admin-sales-history"
  | "messenger"
  | "tasks"
  | "sku-list"
  | "procurement"
  | "procurement-demand"
  | "procurement-order"
  | "procurement-reference"
  | "ved"
  | "ved-orders"
  | "ved-offers"
  | "ved-registry"
  | "ved-documents"
  | "ved-references"
  | "manager"
  | "analytics"
  | "analytics-products"
  | "analytics-reference"
  | "ozon"
  | "wildberries"
  | "yandex-market"
  | MarketplaceNavKey;


type VedOrderSource =
  | "zakup"
  | "ved"
  | null;


// ============================================================
// ОБОЛОЧКА WORKSPACE
// ============================================================

export default function WorkspaceShell({
  children,
  module = false,
}: WorkspaceShellProps) {

  const rawPathname = usePathname() ?? "/";
  const sandbox = useSandbox();
  const work = useWork();
  const route = sandbox ? rawPathname.slice("/sandbox".length) || "/" : rawPathname;
  const pathname = canonicalWorkspacePath(route);
  const linkTo = (href: string) => sandbox ? previewHref(href) : href;
  const visible = (href: string) => sandbox ? visibleInPreview(sandbox.role, href) : pageAllowed(work,href);

  // One consistent accent across each marketplace's page and shell.
  // All other routes, including China procurement and VED, use emerald.
  const accentArea =
    pathname === "/ozon" || pathname.startsWith("/ozon/")
      ? "ozon"
      : pathname === "/wildberries" || pathname.startsWith("/wildberries/")
        ? "wildberries"
        : pathname === "/yandex-market" || pathname.startsWith("/yandex-market/")
          ? "yandex-market"
          : "general";


  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    setSidebarCollapsed(document.documentElement.hasAttribute("data-workspace-sidebar-collapsed"));
  }, []);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileViewport, setMobileViewport] = useState(false);
  const logoButton = useRef<HTMLButtonElement>(null);
  const menuExpanded = mobileViewport ? mobileMenuOpen : !sidebarCollapsed;

  useEffect(() => {
    const viewport = window.matchMedia("(max-width: 800px)");
    const syncViewport = () => {
      setMobileViewport(viewport.matches);
      if (!viewport.matches) setMobileMenuOpen(false);
    };
    syncViewport();
    viewport.addEventListener("change", syncViewport);
    return () => viewport.removeEventListener("change", syncViewport);
  }, []);

  function closeMobileMenu() {
    setMobileMenuOpen(false);
    requestAnimationFrame(() => logoButton.current?.focus());
  }

  const [sectionMenus, setSectionMenus] = useState<Partial<Record<MarketplaceSlug | "manager", boolean>>>({});
  const managerExpanded = sectionMenus.manager ?? pathname === "/manager";
  const [vedMenuExpanded, setVedMenuExpanded] = useState(false);
  const [procurementMenu, setProcurementMenu] = useState<boolean | null>(null);
  const [analyticsMenu, setAnalyticsMenu] = useState<boolean | null>(null);
  const analyticsExpanded = analyticsMenu ?? pathname.startsWith("/analytics/");
  const dailyExportsActive = pathname === "/admin/scheduler" || pathname.startsWith("/admin/scheduler/");
  const [dailyExportsExpanded, setDailyExportsExpanded] = useState(dailyExportsActive);

  const [
    pendingNavKey,
    setPendingNavKey,
  ] =
    useState<WorkspaceNavKey | null>(
      null
    );


  const [
    vedOrderSource,
    setVedOrderSource,
  ] =
    useState<VedOrderSource>(
      null
    );


  const adminMode =
    pathname ===
      "/admin"
    ||
    pathname.startsWith(
      "/admin/"
    );


  const sidebarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const viewport = window.matchMedia("(max-width: 800px)");
    const toggle = logoButton.current;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && viewport.matches && !event.defaultPrevented) {
        setMobileMenuOpen(false);
        requestAnimationFrame(() => toggle?.focus());
      }
    };
    sidebarRef.current?.querySelector<HTMLAnchorElement>("a")?.focus();
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [mobileMenuOpen]);

  const cancelSidebarMotion = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelSidebarMotion.current?.(), []);
  useEffect(() => {
    const sidebar = sidebarRef.current;
    if (sidebar) return bindSidebarScroll(sidebar);
  }, [adminMode]);




  const isVedOrderDetail =
    pathname.startsWith("/ved/orders/");


  const procurementPage = procurementSection(pathname, vedOrderSource);
  const procurementExpanded = procurementMenu ?? procurementPage !== null;

  useEffect(() => {
    if (procurementPage) setProcurementMenu(true);
  }, [pathname, procurementPage]);

  // Opening a report directly or via browser history reveals its group.
  useEffect(() => {
    const market = MARKETPLACES.find(({ slug }) => pathname === "/" + slug || pathname.startsWith("/" + slug + "/"));
    const group = pathname === "/manager" ? "manager" : market?.slug;
    if (group) setSectionMenus(previous => previous[group] ? previous : ({ ...previous, [group]: true }));
  }, [pathname]);

  useEffect(() => {
    if (dailyExportsActive) setDailyExportsExpanded(true);
  }, [pathname, dailyExportsActive]);

  // Keep VED subnavigation visible on its own pages; other modules stay uncluttered.
  useEffect(() => {
    if (
      pathname === "/ved/orders" ||
      pathname === "/ved/commercial-offers" ||
      pathname === "/ved/registry" || pathname.startsWith("/ved/registry/") ||
      pathname === "/ved/documents" ||
      pathname === "/ved/references" ||
      isVedOrderDetail
    ) {
      setVedMenuExpanded(true);
    }
  }, [pathname, isVedOrderDetail]);


  // ==========================================================
  // ИСТОЧНИК ОТКРЫТИЯ ДЕТАЛЬНОЙ СТРАНИЦЫ ЗАКАЗА
  //
  // ?from=zakup -> заказ открыт из Закупа
  // ?from=ved   -> заказ открыт из ВЭД
  //
  // Если параметра нет, считаем страницу частью ВЭД.
  // Это безопасное поведение для старых ссылок.
  // ==========================================================

  useEffect(
    () => {

      if (
        !isVedOrderDetail
      ) {

        setVedOrderSource(
          null
        );

        return;

      }


      try {

        const params =
          new URLSearchParams(
            window.location.search
          );


        const source =
          params.get(
            "from"
          );


        setVedOrderSource(
          source === "zakup"
            ? "zakup"
            : "ved"
        );

      } catch {

        setVedOrderSource(
          "ved"
        );

      }

    },
    [
      pathname,
      isVedOrderDetail,
    ]
  );


  // ==========================================================
  // МГНОВЕННЫЙ ВИЗУАЛЬНЫЙ ОТКЛИК НА ПЕРЕХОД
  // ==========================================================

  useEffect(
    () => {

      setPendingNavKey(
        null
      );

    },
    [
      rawPathname,
    ]
  );


  function handleNavClick(
    event: MouseEvent<HTMLAnchorElement>,
    key: WorkspaceNavKey
  ) {

    if (
      event.defaultPrevented
      ||
      event.button !== 0
      ||
      event.metaKey
      ||
      event.ctrlKey
      ||
      event.shiftKey
      ||
      event.altKey
    ) {

      return;

    }


    setPendingNavKey(
      key
    );

  }


  // ==========================================================
  // АКТИВНЫЙ ПУНКТ МЕНЮ
  // ==========================================================

  function isNavActive(
    key: WorkspaceNavKey
  ) {

    if (pendingNavKey !== null) {
      // The parent VED section must stay selected while a nested link is loading.
      if (key === "ved" && pendingNavKey.startsWith("ved-")) return true;
      if (key === "procurement" && pendingNavKey.startsWith("procurement-")) return true;
      if (key === "admin-daily-exports" && (pendingNavKey === "admin-scheduler" || pendingNavKey === "admin-sales-history")) return true;
      if (MARKETPLACES.some(({slug}) => key === slug && pendingNavKey.startsWith(slug + ":"))) return true;
      return key === pendingNavKey;
    }


    switch (key) {

      case "admin-users":

        return (
          pathname ===
            "/admin/users"
          ||
          pathname.startsWith(
            "/admin/users/"
          )
        );


      case "admin-daily-exports":
        return dailyExportsActive;

      case "admin-scheduler":
        return pathname === "/admin/scheduler";

      case "admin-sales-history":
        return pathname === "/admin/scheduler/sales-history";

      case "admin-api":
        return pathname === "/admin/api" || pathname.startsWith("/admin/api/");


      case "admin-tasks":

        return (
          pathname ===
            "/admin/tasks"
          ||
          pathname.startsWith(
            "/admin/tasks/"
          )
        );


      case "admin-usage":
        return pathname === "/admin/usage";

      case "admin-logs":

        return (
          pathname ===
            "/admin/logs"
          ||
          pathname.startsWith(
            "/admin/logs/"
          )
        );


      case "messenger":
        return pathname === "/messenger";

      case "tasks":

        return (
          pathname ===
            "/tasks"
          ||
          pathname.startsWith(
            "/tasks/"
          )
        );


      case "sku-list":

        return (
          pathname ===
            "/sku-list"
          ||
          pathname.startsWith(
            "/sku-list/"
          )
        );


      case "procurement":
        return procurementPage !== null;
      case "procurement-demand":
      case "procurement-order":
      case "procurement-reference":
        return procurementPage === key;

      case "ved":
        return pathname === "/ved/orders"
          || ["/ved/commercial-offers", "/ved/registry", "/ved/documents", "/ved/references"].some(
            path => pathname === path || pathname.startsWith(path + "/")
          )
          || (isVedOrderDetail && vedOrderSource === "ved");

      case "ved-orders":
        return pathname === "/ved/orders"
          || (isVedOrderDetail && vedOrderSource === "ved");

      case "ved-offers":
        return pathname === "/ved/commercial-offers"
          || pathname.startsWith("/ved/commercial-offers/");

      case "ved-registry":
        return pathname === "/ved/registry"
          || pathname.startsWith("/ved/registry/");

      case "ved-documents":
        return pathname === "/ved/documents"
          || pathname.startsWith("/ved/documents/");

      case "ved-references":
        return pathname === "/ved/references"
          || pathname.startsWith("/ved/references/");

      case "manager":
        return pathname === "/manager";
      case "analytics":
        return pathname.startsWith("/analytics/");
      case "analytics-products":
        return pathname === "/analytics/new-products";
      case "analytics-reference":
        return pathname === "/analytics/reference";

      case "ozon":

        return (
          pathname ===
            "/ozon"
          ||
          pathname.startsWith(
            "/ozon/"
          )
        );


      case "wildberries":

        return (
          pathname ===
            "/wildberries"
          ||
          pathname.startsWith(
            "/wildberries/"
          )
        );


      case "yandex-market":

        return (
          pathname ===
            "/yandex-market"
          ||
          pathname.startsWith(
            "/yandex-market/"
          )
        );


      default:

        return false;

    }

  }


  function navClass(
    key: WorkspaceNavKey
  ) {

    return (
      isNavActive(
        key
      )

        ? "home-workspace-link home-workspace-link--active"

        : "home-workspace-link"
    );

  }


  // ==========================================================
  // СВОРАЧИВАНИЕ
  // ==========================================================

  const messengerNotifications = useMessengerNotifications(pathname, !!sandbox);

  const messengerLink = (
    <Link
      href={linkTo("/messenger")}
      onClick={event => handleNavClick(event, "messenger")}
      className={`${navClass("messenger")} home-workspace-link--utility ${messengerStyles.navLink}`}
      aria-current={isNavActive("messenger") ? "page" : undefined}
      aria-label={messengerNotifications.unread ? `Мессенджер, непрочитанных: ${messengerNotifications.unread}` : "Мессенджер"}
    >
      <span className="home-workspace-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M17 7V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
          <path d="M10 8h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2v3l-4-3h-5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z" />
        </svg>
      </span>
      <span className="home-workspace-label">Мессенджер</span>
      {messengerNotifications.unread > 0 && <span className={messengerStyles.navBadge} aria-hidden="true">{messengerNotifications.unread > 99 ? "99+" : messengerNotifications.unread}</span>}
    </Link>
  );

  function toggleSidebar() {
    cancelSidebarMotion.current?.();
    const shell = sidebarRef.current?.closest<HTMLElement>(".home-shell");
    if (shell) cancelSidebarMotion.current = beginSidebarMotion(shell);

    const collapsed = !document.documentElement.hasAttribute("data-workspace-sidebar-collapsed");
    document.documentElement.toggleAttribute("data-workspace-sidebar-collapsed", collapsed);
    setSidebarCollapsed(collapsed);

    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      // The open document still uses the selected sidebar state.
    }
  }


  return (

    <div
      data-accent-area={accentArea}
      data-workspace-mode={adminMode ? "admin" : "work"}
      data-mobile-menu-open={mobileMenuOpen || undefined}
      data-sidebar-ready={sidebarCollapsed === null ? undefined : ""}
      data-messenger={pathname === "/messenger" ? "true" : undefined}
      className={
        "home-shell"
        + (sidebarCollapsed ? " home-shell--sidebar-collapsed" : "")
        + (pathname === "/" ? " home-shell--dashboard" : "")
      }
    >

      <title>{(sandbox ? "Песочница · " : "") + workspaceTabTitle(pathname, messengerNotifications.unread)}</title>
      <button ref={logoButton} type="button" className="home-company-logo"
        aria-controls="workspace-sidebar"
        aria-expanded={menuExpanded}
        aria-label={menuExpanded ? "ПАНДА — свернуть левое меню" : "ПАНДА — развернуть левое меню"}
        onClick={() => {
          if (!mobileViewport) toggleSidebar();
          else if (mobileMenuOpen) closeMobileMenu();
          else setMobileMenuOpen(true);
        }}>
        <WorkspaceCompanyLogo />
      </button>

      {/* ==========================================
          ЛЕВОЕ МЕНЮ
          ========================================== */}

      <aside
        ref={sidebarRef}
        id="workspace-sidebar"
        onClick={(event) => {
          if (mobileMenuOpen && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
            && event.target instanceof Element && event.target.closest("a[href]")) closeMobileMenu();
        }}
        className=
          "home-sidebar"
      >

        {
          adminMode

            ? (

              <nav
                className=
                  "home-workspaces home-workspaces-primary"

                aria-label=
                  "Администрирование"
              >

                <Link
                  href="/admin/users"

                  onClick={
                    event =>
                      handleNavClick(
                        event,
                        "admin-users"
                      )
                  }

                  className={
                    navClass(
                      "admin-users"
                    )
                  }

                  aria-current={
                    isNavActive(
                      "admin-users"
                    )

                      ? "page"

                      : undefined
                  }

                  aria-label="Сотрудники"
                >

                  <span className="home-workspace-icon">
                    <AdminEmployeesIcon />
                  </span>


                  <span
                    className=
                      "home-workspace-label"
                  >
                    Сотрудники
                  </span>

                </Link>

                <Link href="/admin/roles" prefetch={false}
                  className={"home-workspace-link" + (pathname === "/admin/roles" ? " home-workspace-link--active" : "")}
                  aria-current={pathname === "/admin/roles" ? "page" : undefined} aria-label="Роли и права">
                  <span className="home-brand-icon"><EmeraldSidebarIcon kind="references" /></span>
                  <span className="home-workspace-label">Роли и права</span>
                </Link>
                <Link
                  href="/admin/api"
                  onClick={event => handleNavClick(event, "admin-api")}
                  className={navClass("admin-api")}
                  aria-current={isNavActive("admin-api") ? "page" : undefined}
                  aria-label="API"
                >
                  <span className="home-brand-icon"><EmeraldSidebarIcon kind="api" /></span>
                  <span className="home-workspace-label">API</span>
                </Link>
                <Link href="/admin/usage" className={navClass("admin-usage")}
                  aria-current={isNavActive("admin-usage") ? "page" : undefined}
                  onClick={event => handleNavClick(event, "admin-usage")} aria-label="Статистика">
                  <span className="home-brand-icon"><EmeraldSidebarIcon kind="analytics" /></span>
                  <span className="home-workspace-label">Статистика</span>
                </Link>
                <Link href="/admin/storage" prefetch={false}
                  className={"home-workspace-link" + (pathname === "/admin/storage" ? " home-workspace-link--active" : "")}
                  aria-current={pathname === "/admin/storage" ? "page" : undefined} aria-label="Файловое хранилище">
                  <span className="home-brand-icon"><EmeraldSidebarIcon kind="documents" /></span>
                  <span className="home-workspace-label">Файловое хранилище</span>
                </Link>
                <Link href="/admin/versions" prefetch={false}
                  className={"home-workspace-link" + (pathname === "/admin/versions" ? " home-workspace-link--active" : "")}
                  aria-current={pathname === "/admin/versions" ? "page" : undefined} aria-label="Управление версиями">
                  <span className="home-brand-icon"><EmeraldSidebarIcon kind="registry" /></span>
                  <span className="home-workspace-label">Управление версиями</span>
                </Link>
                <div className="home-ved-nav-group home-daily-exports-nav">
                  <div className="home-ved-nav-parent">
                    <Link
                      href="/admin/scheduler"
                      onClick={event => {
                        setDailyExportsExpanded(true);
                        if (pathname !== "/admin/scheduler") handleNavClick(event, "admin-scheduler");
                      }}
                      className={navClass("admin-daily-exports")}
                      aria-label="Ежедневные выгрузки"
                    >
                      <span className="home-brand-icon"><EmeraldSidebarIcon kind="scheduler" /></span>
                      <span className="home-workspace-label">Ежедневные выгрузки</span>
                    </Link>
                    <button
                      className="home-ved-nav-toggle"
                      type="button"
                      aria-label={dailyExportsExpanded ? "Свернуть ежедневные выгрузки" : "Развернуть ежедневные выгрузки"}
                      aria-expanded={dailyExportsExpanded}
                      aria-controls="workspace-daily-exports-subnav"
                      onClick={() => setDailyExportsExpanded(open => !open)}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                    </button>
                  </div>
                  <nav
                    id="workspace-daily-exports-subnav"
                    aria-label="Подразделы ежедневных выгрузок"
                    className={`home-ved-subnav${dailyExportsExpanded ? "" : " home-ved-subnav--hidden"}`}
                  >
                    {([
                      { key: "admin-scheduler", label: "Планировщик", href: "/admin/scheduler", icon: "scheduler" },
                      { key: "admin-sales-history", label: "История продаж", href: "/admin/scheduler/sales-history", icon: "list" },
                    ] as const).map(item => (
                      <Link
                        key={item.key}
                        href={item.href}
                        onClick={event => { if (pathname !== item.href) handleNavClick(event, item.key); }}
                        aria-current={isNavActive(item.key) ? "page" : undefined}
                        className={`home-ved-subnav-link${isNavActive(item.key) ? " home-ved-subnav-link--active" : ""}`}
                        aria-label={item.label}
                      >
                        <span className="home-ved-subnav-icon home-brand-icon"><EmeraldSidebarIcon kind={item.icon} /></span>
                        <span className="home-ved-subnav-label">{item.label}</span>
                      </Link>
                    ))}
                  </nav>
                </div>

              </nav>

            )

            : (

              <nav
                className=
                  "home-workspaces home-workspaces-primary"

                aria-label=
                  "Рабочие пространства"
              >
                {(sandbox || work.admin) && <EnvironmentSwitch sandbox={!!sandbox} />}

                <Link
                  href={linkTo("/sku-list")} style={visible("/sku-list") ? undefined : {display:"none"}}

                  onClick={
                    event =>
                      handleNavClick(
                        event,
                        "sku-list"
                      )
                  }

                  className={
                    navClass(
                      "sku-list"
                    )
                  }

                  aria-current={
                    isNavActive(
                      "sku-list"
                    )

                      ? "page"

                      : undefined
                  }

                  aria-label="Список артикулов"
                >

                  <span className="home-brand-icon"><EmeraldSidebarIcon kind="list" /></span>


                  <span
                    className=
                      "home-workspace-label"
                  >
                    Список артикулов
                  </span>

                </Link>


                {visible("/zakup") && <div className="home-ved-nav-group">
                  <div className="home-ved-nav-parent">
                    <button type="button" className={navClass("procurement")}
                      aria-label="Закуп" aria-expanded={procurementExpanded} aria-controls="workspace-procurement-subnav"
                      data-sidebar-disclosure={procurementExpanded}
                      onClick={event => {
                        if (!event.currentTarget.closest(".home-shell--sidebar-collapsed") ||
                            window.matchMedia("(max-width: 800px)").matches) setProcurementMenu(!procurementExpanded);
                      }}>
                      <span className="home-brand-icon"><EmeraldSidebarIcon kind="box" /></span>
                      <span className="home-workspace-label">Закуп</span>
                      <span className="home-ved-nav-toggle home-marketplace-chevron" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </button>
                  </div>
                  <nav id="workspace-procurement-subnav" aria-label="Подразделы закупа"
                    className={`home-ved-subnav${procurementExpanded ? "" : " home-ved-subnav--hidden"}`}>
                    {([
                      { key: "procurement-demand", label: "Расчёт потребности", href: "/zakup", icon: "calculator" },
                      { key: "procurement-order", label: "Сформировать заказ", href: "/zakup/order", icon: "orders" },
                      { key: "procurement-reference", label: "Справочник", href: "/zakup/reference", icon: "references" },
                    ] as const).filter(item => visible(item.href)).map(item => (
                      <Link key={item.key} href={linkTo(item.href)} aria-label={item.label}
                        onClick={event => { setProcurementMenu(true); handleNavClick(event, item.key); }}
                        className={`home-ved-subnav-link${isNavActive(item.key) ? " home-ved-subnav-link--active" : ""}`}
                        aria-current={isNavActive(item.key) ? "page" : undefined}>
                        <span className="home-ved-subnav-icon home-brand-icon"><EmeraldSidebarIcon kind={item.icon} /></span>
                        <span className="home-ved-subnav-label">{item.label}</span>
                      </Link>
                    ))}
                  </nav>
                </div>}

                <div className="home-ved-nav-group" style={["/ved/orders","/ved/documents","/ved/references","/ved/commercial-offers","/ved/registry"].some(visible) ? undefined : {display:"none"}}>
                  <div className="home-ved-nav-parent">
                    <button
                      type="button"
                      data-sidebar-disclosure={vedMenuExpanded}
                      onClick={event => {
                        if (!event.currentTarget.closest(".home-shell--sidebar-collapsed") ||
                            window.matchMedia("(max-width: 800px)").matches) {
                          setVedMenuExpanded(open => !open);
                        }
                      }}
                      className={navClass("ved")}
                      aria-label="ВЭД"
                      aria-expanded={vedMenuExpanded}
                      aria-controls="workspace-ved-subnav"
                    >
                      <span className="home-brand-icon"><EmeraldSidebarIcon kind="globe" /></span>
                      <span className="home-workspace-label">ВЭД</span>
                      <span className="home-ved-nav-toggle home-marketplace-chevron" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </button>
                  </div>
                  <nav
                    id="workspace-ved-subnav"
                    className={`home-ved-subnav${vedMenuExpanded ? "" : " home-ved-subnav--hidden"}`}
                    aria-label="Подразделы ВЭД"
                  >
                    {([
                      { key: "ved-orders", label: "Заказы", href: "/ved/orders", icon: "orders" },
                      { key: "ved-offers", label: "Коммерческие предложения", href: "/ved/commercial-offers", icon: "offers" },
                      { key: "ved-registry", label: "Реестр товаров и расчётов", href: "/ved/registry", icon: "registry" },
                      { key: "ved-documents", label: "Документы", href: "/ved/documents", icon: "documents" },
                      { key: "ved-references", label: "Справочник", href: "/ved/references", icon: "references" },
                    ] as const).filter(item => visible(item.href)).map(item => (
                      <Link
                        key={item.key}
                        href={linkTo(item.href)}
                        onClick={event => {
                          setVedMenuExpanded(true);
                          handleNavClick(event, item.key);
                        }}
                        className={`home-ved-subnav-link${isNavActive(item.key) ? " home-ved-subnav-link--active" : ""}`}
                        aria-current={isNavActive(item.key) ? "page" : undefined}
                        aria-label={item.label}
                      >
                        <span className="home-ved-subnav-icon home-brand-icon">
                          <EmeraldSidebarIcon kind={item.icon} />
                        </span>
                        <span className="home-ved-subnav-label">{item.label}</span>
                      </Link>
                    ))}
                  </nav>
                </div>


                {visible("/manager") && <div className="home-ved-nav-group">
                  <div className="home-ved-nav-parent">
                    <button type="button" className={navClass("manager")} data-sidebar-disclosure={managerExpanded}
                      aria-label="Руководство" aria-expanded={managerExpanded}
                      aria-controls="workspace-manager-subnav"
                      onClick={event => {
                        if (event.currentTarget.closest(".home-shell--sidebar-collapsed") &&
                            window.matchMedia("(min-width: 801px)").matches) return;
                        setSectionMenus(previous => ({ ...previous, manager: !managerExpanded }));
                      }}>
                      <span className="home-brand-icon"><EmeraldSidebarIcon kind="briefcase" /></span>
                      <span className="home-workspace-label">Руководство</span>
                      <span className="home-ved-nav-toggle home-marketplace-chevron" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </button>
                  </div>
                  <nav id="workspace-manager-subnav" aria-label="Подразделы руководства"
                    className={`home-ved-subnav${managerExpanded ? "" : " home-ved-subnav--hidden"}`}>
                    <Link href={linkTo("/manager")} prefetch={false} aria-label="Финансы"
                      aria-current={isNavActive("manager") ? "page" : undefined}
                      onClick={event => {
                        if (rawPathname !== "/manager") handleNavClick(event, "manager");
                      }}
                      className={`home-ved-subnav-link${isNavActive("manager") ? " home-ved-subnav-link--active" : ""}`}>
                      <span className="home-ved-subnav-icon home-brand-icon"><EmeraldSidebarIcon kind="finance" /></span>
                      <span className="home-ved-subnav-label">Финансы</span>
                    </Link>
                  </nav>
                </div>}

                {visible("/analytics") && <div className="home-ved-nav-group">
                  <div className="home-ved-nav-parent">
                    <button type="button" data-sidebar-disclosure={analyticsExpanded} className={navClass("analytics")}
                      aria-label="Аналитика" aria-expanded={analyticsExpanded} aria-controls="workspace-analytics-subnav"
                      onClick={event => {
                        if (!event.currentTarget.closest(".home-shell--sidebar-collapsed") ||
                            window.matchMedia("(max-width: 800px)").matches) setAnalyticsMenu(!analyticsExpanded);
                      }}>
                      <span className="home-brand-icon"><EmeraldSidebarIcon kind="analytics" /></span>
                      <span className="home-workspace-label">Аналитика</span>
                      <span className="home-ved-nav-toggle home-marketplace-chevron" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </button>
                  </div>
                  <nav id="workspace-analytics-subnav" aria-label="Подразделы аналитики"
                    className={`home-ved-subnav${analyticsExpanded ? "" : " home-ved-subnav--hidden"}`}>
                    {([
                      {key:"analytics-products",href:"/analytics/new-products",label:"Новые товары",icon:"calculator"},
                      {key:"analytics-reference",href:"/analytics/reference",label:"Справочник",icon:"references"},
                    ] as const).filter(item => visible(item.href)).map(item => (
                      <Link key={item.key} href={linkTo(item.href)} aria-label={item.label}
                        onClick={event => { setAnalyticsMenu(true); handleNavClick(event,item.key); }}
                        className={`home-ved-subnav-link${isNavActive(item.key) ? " home-ved-subnav-link--active" : ""}`}
                        aria-current={isNavActive(item.key) ? "page" : undefined}>
                        <span className="home-ved-subnav-icon home-brand-icon"><EmeraldSidebarIcon kind={item.icon}/></span>
                        <span className="home-ved-subnav-label">{item.label}</span>
                      </Link>
                    ))}
                  </nav>
                </div>}

                {MARKETPLACES.map(({slug: market, label, icon}) => {
                  const active = isNavActive(market);
                  const expanded = sectionMenus[market] ?? active;
                  const sections = marketplaceSections(market).filter(({ path }) => {
                    // Пока инструменты КМ в разработке, оставляем их в меню песочницы.
                    if (!sandbox && work.role === "category_manager" && (path === "heatmap" || path === "repricer")) return false;
                    return visible(marketplaceHref(market, path));
                  });
                  if (!sections.length) return null;
                  const activeSection = marketplaceSectionForPath(market, pathname);
                  return (
                    <div className="home-ved-nav-group" key={market}>
                      <div className="home-ved-nav-parent">
                        <button type="button" data-marketplace={market} data-marketplace-toggle="true"
                          data-marketplace-expanded={expanded} data-sidebar-disclosure={expanded}
                          onClick={event => {
                            const narrow = window.matchMedia("(min-width: 801px)").matches &&
                              Boolean(event.currentTarget.closest(".home-shell--sidebar-collapsed"));
                            if (!narrow) setSectionMenus(previous => ({ ...previous, [market]: !(previous[market] ?? active) }));
                          }}
                          className={navClass(market)}
                          aria-label={label}
                          aria-expanded={expanded} aria-controls={"workspace-market-" + market}>
                          <span className="home-brand-icon"><EmeraldSidebarIcon kind={icon} /></span>
                          <span className="home-workspace-label">{label}</span>
                          <span className="home-ved-nav-toggle home-marketplace-chevron" aria-hidden="true">
                            <svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
                          </span>
                        </button>
                      </div>
                      <nav id={"workspace-market-" + market}
                        aria-label={"Подразделы " + label}
                        className={`home-ved-subnav${expanded ? "" : " home-ved-subnav--hidden"}`}>
                        {sections.map(section => {
                          const href = linkTo(marketplaceHref(market, section.path));
                          const key: MarketplaceNavKey = `${market}:${section.path}`;
                          const current = pendingNavKey !== null ? pendingNavKey === key : activeSection === section.path;
                          return (
                            <Link key={section.path} href={href} aria-current={current ? "page" : undefined}
                              onClick={event => {
                                setSectionMenus(previous => ({ ...previous, [market]: true }));
                                if (rawPathname !== href) handleNavClick(event, key);
                              }}
                              aria-label={section.label}
                              className={`home-ved-subnav-link${current ? " home-ved-subnav-link--active" : ""}`}>
                              <span className="home-ved-subnav-icon home-brand-icon"><EmeraldSidebarIcon kind={section.icon} /></span>
                              <span className="home-ved-subnav-label">{section.label}</span>
                            </Link>
                          );
                        })}
                      </nav>
                    </div>
                  );
                })}

              </nav>

            )
        }


        {
          adminMode
            ? (
              <nav
                className="home-workspaces home-workspaces-secondary"
                aria-label="Дополнительные разделы администрирования"
              >
                {messengerLink}
                <Link
                  href="/admin/tasks"
                  onClick={
                    event =>
                      handleNavClick(
                        event,
                        "admin-tasks"
                      )
                  }
                  className={`${navClass("admin-tasks")} home-workspace-link--utility`}
                  aria-current={
                    isNavActive("admin-tasks")
                      ? "page"
                      : undefined
                  }
                  aria-label="Задачи"
                >
                  <span className="home-workspace-icon">
                    <HomeTasksIcon />
                  </span>
                  <span className="home-workspace-label">
                    Задачи
                  </span>
                </Link>

                <Link
                  href="/admin/logs"
                  onClick={
                    event =>
                      handleNavClick(
                        event,
                        "admin-logs"
                      )
                  }
                  className={navClass("admin-logs")}
                  aria-current={
                    isNavActive("admin-logs")
                      ? "page"
                      : undefined
                  }
                  aria-label="История логов"
                >
                  <span className="home-workspace-icon">
                    <HistoryLogIcon />
                  </span>
                  <span className="home-workspace-label">
                    История логов
                  </span>
                </Link>
              </nav>
            )
            : (
              <nav
                className="home-workspaces home-workspaces-secondary"
                aria-label="Дополнительные рабочие разделы"
              >
                {sandbox && <QuickAccess />}
                {messengerLink}
                <Link
                  href={linkTo("/tasks")}
                  onClick={
                    event =>
                      handleNavClick(
                        event,
                        "tasks"
                      )
                  }
                  className={`${navClass("tasks")} home-workspace-link--utility`}
                  aria-current={
                    isNavActive("tasks")
                      ? "page"
                      : undefined
                  }
                  aria-label="Задачи"
                >
                  <span className="home-workspace-icon">
                    <HomeTasksIcon />
                  </span>
                  <span className="home-workspace-label">
                    Задачи
                  </span>
                </Link>
              </nav>
            )
        }

      </aside>
      <TableColumns key={pathname} />
      {!sandbox && <MessengerToast sidebarRef={sidebarRef} toast={messengerNotifications.toast} dismiss={messengerNotifications.dismiss} />}

      {mobileMenuOpen && (
        <button
          type="button"
          className="workspace-mobile-menu-backdrop"
          aria-label="Закрыть меню"
          tabIndex={-1}
          onClick={closeMobileMenu}
        />
      )}


      {/* ==========================================
          ОСНОВНАЯ ЧАСТЬ
          ========================================== */}

      <div
        inert={mobileMenuOpen}
        className=
          "home-main"
      >

        <header
          className=
            "home-topbar"
        >
          <div className="workspace-topbar-path">
            {pathname !== "/" && pathname !== "/admin" && (
              <Breadcrumbs items={workspaceBreadcrumbs(pathname, vedOrderSource).map(item =>
                sandbox ? { ...item, href: linkTo(item.href) } : item)} />
            )}
          </div>
          {sandbox ? <SandboxHeader /> : <HomeHeaderActions />}

        </header>


        <div
          className={
            `home-content workspace-content${
              module
                ? " workspace-content--module"
                : ""
            }`
          }
        >

          {sandbox && <SandboxToolbar />}
          {children}

        </div>




      </div>

    </div>

  );

}
