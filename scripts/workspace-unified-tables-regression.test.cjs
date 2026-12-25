"use strict";
const assert = require("node:assert/strict");
// Standalone Node tests need the same AsyncLocalStorage global as the Next runtime.
globalThis.AsyncLocalStorage ??= require("node:async_hooks").AsyncLocalStorage;
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname,"..");
const read = name => fs.readFileSync(path.join(root,name),"utf8");

const css=read("app/workspace-unified-tables.css");
const shell=read("app/WorkspaceShell.tsx");
const tokens=read("app/workspace-unified-champagne.css");
const sku=read("app/sku-list/sku-list.css");
const procurement=read("app/zakup/ZakupDemandTableClient.tsx");
const ym=read("app/yandex-market/YandexProductsTableClient.tsx");

assert.ok(shell.indexOf('import '+JSON.stringify("./workspace-unified-tables.css")+';') >
  shell.indexOf('import '+JSON.stringify("./workspace-unified-champagne.css")+';'),"table layer must follow approved palette");
assert.match(css,/\.home-shell\[data-accent-area\] table thead > tr > th/);
assert.match(css,/\.home-shell\[data-accent-area\] table tbody > tr > td/);
const foundation = read("app/ui/tokens.css");
assert.match(foundation, /--ui-theme-page: #eceef0/);
assert.match(foundation, /html\[data-theme="dark"\]\s*\{[^}]*--ui-theme-page: #171819/);
assert.match(css, /--panda-table-background: var\(--ui-theme-surface\)/);
assert.match(css, /--panda-table-border: var\(--ui-theme-border\)/);
assert.match(css, /height: var\(--ui-table-header-height\)/);
assert.match(css, /height: var\(--ui-table-row-height\)/);
assert.match(css,/table tbody > tr:nth-child\(even\)/);
assert.match(css,/\.ym-product-details:nth-of-type\(even\)/);
assert.match(css,/\.zakup-demand-table tbody > tr > td/);
assert.match(css,/\.zakup-products-mp-group/);
assert.match(css,/\.sku-list-total-cell/);
assert.match(css,/\.ozf-discontinued > td/);
assert.match(css,/notification-focus/);
assert.match(css,/\.ozf-missing-explainer/);
assert.doesNotMatch(css,/@media\s*\(\s*prefers-color-scheme/);
assert.doesNotMatch(css,/(?:^|\n)\s*(?:body|html|:root)\s+table\b/);
assert.match(tokens,/--ws-page: var\(--ui-theme-page\)/);
assert.match(sku,/height: 39px/);
assert.match(sku,/height: 42px/);
assert.match(procurement,/className="table zakup-sortable-table zakup-demand-table"/);
assert.match(ym,/ym-products-grid ym-product-summary/);
const count = (source,char) => Array.from(source).filter(x=>x===char).length;
assert.equal(count(css,"{"),count(css,"}"),"CSS block braces");
console.log("PASS PANDA tables: all workspace table geometry, compact SKU reference, procurement, finance, YM grid, independent light/dark palette and status preservation");

// The two header tiers share a continuous background up to the warehouse columns.
assert.match(css,/\.zakup-products-mp-group\s*\{[^}]*border-bottom: 0 !important/);
assert.match(css,/table thead > tr > th\s*\{[^}]*border-right: 0 !important/);
assert.doesNotMatch(css,/\.zakup-products-subheader-row > th:last-child\s*\{[^}]*border-right: [1-9]/);
assert.match(css,/\.zakup-sortable-table thead > tr > th:is\(:hover, :focus-within\)\s*\{\s*background: var\(--panda-table-hover\) !important/);
assert.match(css,/\.zakup-sortable-table thead > tr > th > \.zakup-sort-button:hover\s*\{\s*background: transparent !important/);
const disclosure = read("app/WorkspaceCollapsiblePanel.tsx");
for (const [slug, market] of [["ozon","ozon"],["wildberries","wb"],["yandex-market","yandex"]]) {
  const financePage = read('app/'+slug+'/financier/page.tsx');
  assert.ok(financePage.includes('<FinanceWorkspace market="'+market+'">'), slug);
  assert.doesNotMatch(financePage,/MarketplaceFinancePanel|ws-panel-message|Пока без себестоимости|Подробная аналитика доступна/);
}
assert.match(disclosure,/role=\{collapsible \? "button" : undefined\}/);
assert.match(disclosure,/\(!collapsible \|\| expanded\) && children/);
assert.match(read("app/ved/page.tsx"), /title="Заказы ВЭД"\s+initiallyExpanded/);
for (const file of ["app/ved/commercial-offers/VedOfferUploadDialog.tsx", "app/ved/registry/calculator/VedWholeOfferCalculator.tsx", "app/ved/references/VedTariffEditor.tsx"]) {
  assert.match(read(file), /import Button from "@\/app\/ui\/Button"/);
}
assert.doesNotMatch(read("app/ved/commercial-offers/ved-offer-upload.css"),/\.ved-offer-upload-launch\s*\{|\.ved-offer-upload-launch:hover/);
assert.doesNotMatch(read("app/ved/registry/calculator/ved-whole-offer.css"),/\.ved-offer-actions button/);
assert.doesNotMatch(read("app/ved/references/ved-tariffs.css"),/\.ved-tariffs-edit-button:hover/);
console.log("PASS PANDA grouped headers, VED shared buttons and static finance panels");

const navTs = require("typescript");
function loadTs(source, deps = {}) {
  const mod = { exports: {} };
  const output = navTs.transpileModule(read(source), { compilerOptions: { module: navTs.ModuleKind.CommonJS, target: navTs.ScriptTarget.ES2022 } }).outputText;
  new Function("module","exports","require",output)(mod, mod.exports, id => {
    if (Object.hasOwn(deps,id)) return deps[id];
    throw Error("Unexpected import: " + id);
  });
  return mod.exports;
}
const mpNav = loadTs("app/ui/marketplace-navigation.ts");
const crumbs = loadTs("app/ui/workspace-breadcrumb-routes.ts", {"./marketplace-navigation":mpNav});
const tabTitle = crumbs.workspaceTabTitle;
for (const [route, label] of Object.entries({
  "/":"ПАНДА", "/login":"Вход — ПАНДА", "/zakup":"Закуп — ПАНДА",
  "/sku-list":"Список артикулов — ПАНДА", "/tasks":"Задачи — ПАНДА",
  "/ved/orders":"Заказы ВЭД — ПАНДА", "/ved":"Заказы ВЭД — ПАНДА",
  "/ved-orders/123":"Заказ ВЭД — ПАНДА", "/zakup/order/123":"Заказ в Китай — ПАНДА",
  "/financier/ozon":"Финансы Ozon — ПАНДА", "/unregistered/123":"ПАНДА",
})) assert.equal(tabTitle(route, 5), label);
assert.equal(tabTitle("/messenger", 0), "Мессенджер — ПАНДА");
assert.equal(tabTitle("/messenger/", 5), "(5) Мессенджер — ПАНДА");
assert.equal(tabTitle("/messenger", 100), "(99+) Мессенджер — ПАНДА");
for (const {internalPath, publicPath, legacyPath} of mpNav.MARKETPLACE_PAGE_ROUTES) {
  const market = mpNav.MARKETPLACES.find(m => internalPath.startsWith("/" + m.slug + "/"));
  assert.ok(tabTitle(internalPath).endsWith(" " + market.label + " — ПАНДА"));
  assert.equal(tabTitle(publicPath), tabTitle(internalPath));
  assert.equal(tabTitle(legacyPath), tabTitle(internalPath));
}
assert.match(shell, /<title>\{\(sandbox \? "Песочница · " : ""\) \+ workspaceTabTitle\(pathname, messengerNotifications\.unread\)\}<\/title>/);
assert.doesNotMatch(read("app/layout.tsx") + read("app/messenger/page.tsx"), /\btitle\s*:/);
assert.match(read("app/icon.svg"), /viewBox="0 0 32 32"/);
const favicon = fs.readFileSync(path.join(root, "app/favicon.ico"));
assert.equal(favicon.readUInt16LE(2), 1);
assert.equal(favicon.readUInt16LE(4), 4);
assert.deepEqual([0,1,2,3].map(i => favicon[6 + i * 16]), [16,32,48,64]);
console.log("PASS PANDA tab titles, marketplace aliases, unread count and icon sizes");
assert.equal(mpNav.MARKETPLACES.length,3);
for (const {slug,label,suppliesLabel} of mpNav.MARKETPLACES) {
  const entries = mpNav.marketplaceSections(slug);
  const rootPath = "/" + slug;
  assert.deepEqual(entries.map(e => e.path),["sales","financier","supplies","heatmap","repricer"]);
  assert.deepEqual(entries.map(e => e.label),["Выгрузка продаж","Финансы",suppliesLabel,"Тепловая карта","Репрайсер"]);
  assert.equal(mpNav.marketplaceSectionForPath(slug,rootPath),"sales");
  assert.equal(crumbs.canonicalWorkspacePath(rootPath),rootPath+"/sales");
  for (const entry of entries) {
    const href = rootPath+"/"+entry.path;
    assert.ok(fs.existsSync(path.join(root,"app",slug,entry.path,"page.tsx")),href+" route must exist");
    assert.equal(mpNav.marketplaceSectionForPath(slug,href),entry.path);
    assert.deepEqual(crumbs.workspaceBreadcrumbs(href).map(c=>c.label),["Главная",entry.label]);
  }
  const sales = read("app/"+slug+"/page.tsx");
  assert.match(sales,/title="Выгрузка продаж"/);
  assert.doesNotMatch(sales,/<MarketplaceFinancePanel|<MarketplaceSuppliesPanel|<OzonFboSupplyClient|<YandexEligibilityPrecheck|<YandexFbySupplyPlanner/);
  assert.match(read("app/"+slug+"/sales/page.tsx"),/from "\.\.\/page"/);
  assert.match(read("app/"+slug+"/supplies/page.tsx"),/<MarketplaceSuppliesPanel/);
}
assert.equal(mpNav.marketplaceSectionForPath("wildberries","/wildberries/fbw-supplies"),"supplies");
assert.deepEqual(crumbs.workspaceBreadcrumbs("/wildberries/fbw-supplies").map(c=>c.label),["Главная","Поставки FBW","Формирование поставок"]);
assert.equal(mpNav.marketplaceSectionForPath("ozon","/ozon/financier/settings"),"financier");
assert.deepEqual(crumbs.workspaceBreadcrumbs("/ozon/financier/settings").map(c=>c.label),["Главная","Финансы","Настройки финансиста"]);
assert.doesNotMatch(shell,/const salesHref = marketplaceHref\(market, "sales"\)/);
assert.match(shell,/<button type="button" data-marketplace=\{market\} data-marketplace-toggle="true"/);
assert.match(shell,/\[market\]: !\(previous\[market\] \?\? active\)/);
assert.deepEqual(crumbs.workspaceBreadcrumbs("/manager").map(c=>c.label),["Главная","Руководство","Финансы"]);
const managerButton=shell.match(/<button type="button" className=\{navClass\("manager"\)\}[\s\S]*?<\/button>/)?.[0] ?? "";
assert.match(managerButton,/aria-controls="workspace-manager-subnav"[\s\S]*?manager: !managerExpanded/);
assert.match(managerButton,/<EmeraldSidebarIcon kind="briefcase"/);
assert.doesNotMatch(managerButton,/handleNavClick|router\.|href=/);
assert.match(shell,/<nav id="workspace-manager-subnav"[\s\S]*?<Link href=\{linkTo\("\/manager"\)\} prefetch=\{false\} aria-label="Финансы"/);
assert.match(read("app/zakup/ZakupCalculationInfo.tsx"),/<ButtonLink href="\/zakup\/reference\?tab=rules" variant="secondary"/);
assert.doesNotMatch(read("app/manager/manager.css"),/\.home-shell:has\(\.manager-page\)\s*>\s*\.home-main/);
assert.match(shell,/marketplaceSectionForPath\(market, pathname\)/);
assert.match(read("app/EmeraldSidebarIcon.tsx"),/kind === "sales" \? "₽" : "¥"/);
assert.match(read("app/ozon/supplies/page.tsx"),/<OzonFboSupplyClient/);
assert.match(read("app/yandex-market/supplies/page.tsx"),/<YandexFbySupplyPlanner/);
assert.match(read("app/wildberries/supplies/page.tsx"),/href: publicMarketplacePath\("\/wildberries\/fbw-supplies"\)/);
assert.doesNotMatch(read("app/ui/RepricerUnavailable.tsx"),/fetch\(|onClick=|price.*update/i);
console.log("PASS marketplace navigation: five real routes per marketplace, nested active state, breadcrumbs and preserved supply workflows");

const salesCss = read("app/ui/marketplace-sales.css");
const salesComponents = [
  ["ozon","OzonProductsTableClient","OzonUnlinkedProductsClient"],
  ["wildberries","WbProductsTableClient","WbUnmappedProductsTable"],
  ["yandex-market","YandexProductsSectionClient","YandexUnlinkedProductsClient"]
];
for (const [market,products,unlinked] of salesComponents) {
  const page = read("app/"+market+"/page.tsx");
  assert.ok(page.includes("marketplace-sales-page"));
  assert.doesNotMatch(page,/Безопасный режим|Как сверять с кабинетом Ozon|Как теперь считаются данные Wildberries|Как считаются данные Яндекс Маркета|title="Продажи по дням"|<OzonUnifiedSyncClient|<WbSyncClient|label="Обновить данные"/);
  assert.ok(page.indexOf("<"+products) >= 0 && page.indexOf("<"+products) < page.indexOf("<"+unlinked),market+" product table must precede unlinked products");
  assert.match(read("app/"+market+"/"+products+".tsx"),/useWorkspaceDisclosure\(true\)/);
  const rootHref="/"+market;
  assert.deepEqual(crumbs.workspaceBreadcrumbs(rootHref).map(c=>c.label),["Главная","Выгрузка продаж"]);
}
const wbSalesProducts = read("app/wildberries/WbProductsTableClient.tsx");
assert.doesNotMatch(wbSalesProducts, /TaskLauncher|ShareToChat|В чат|\+ Задача/);
assert.doesNotMatch(read("app/ui/MarketplaceSalesBreakdown.tsx"), /TaskLauncher|ShareToChat|В чат|\+ Задача/);
assert.match(wbSalesProducts, /wb-products-product-cell"\s*>\s*<div\s+className="wb-products-product-name"/);
assert.match(read("app/ui/useWorkspaceDisclosure.ts"),/initiallyExpanded = false/);
assert.doesNotMatch(read("app/yandex-market/YandexSyncActionsClient.tsx"),/fetch\(|<button|Обновить данные/);
assert.match(salesCss,/grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
assert.match(salesCss,/height: 100dvh/);
assert.match(salesCss,/marketplace-sales-unlinked \[aria-expanded="true"\]/);
assert.match(salesCss,/overflow: auto/);
assert.match(salesCss,/max-height: none/);
const supplies = read("app/MarketplaceSuppliesPanel.tsx");
assert.match(supplies,/aria-label="Обновить поставки"/);
assert.match(supplies,/aria-busy=\{refreshing\}/);
assert.match(supplies,/void loadOverview\(\s*true/);
assert.match(supplies,/wbRateLimited/);
assert.match(read("app/MarketplaceSuppliesPanel.module.css"),/\.body\s*\{[^}]*padding: var\(--ui-surface-section-padding\)/);
for (const file of ["app/order-heatmap/heatmap.module.css","app/ozon/repricer/repricer.module.css"]) {
  const themed=read(file);
  assert.match(themed,/background: var\(--ws-surface\)/);
  assert.doesNotMatch(themed,/prefers-color-scheme|currentColor 5%/);
}
assert.match(read("app/order-heatmap/HeatmapChart.tsx"),/<DateField/);
assert.match(read("app/order-heatmap/HeatmapChart.tsx"),/<ChoiceField/);
assert.match(read("app/order-heatmap/HeatmapChart.tsx"),/workspace-search-field/);
assert.doesNotMatch(shell,/home-market-theme/);
console.log("PASS marketplace sales first view, automatic-sync status, compact supplies and shared theme");

const sidebarScrollCss = read("app/ui/sidebar-scroll.css");
const sidebarScrollSource = read("app/ui/sidebar-scroll.ts");
const sharedHeaders = read("app/workspace-reference-components.css");
assert.equal((shell.match(/"home-workspaces home-workspaces-primary"/g)||[]).length,2);
assert.match(shell,/ref=\{sidebarRef\}/);
assert.match(shell,/bindSidebarScroll\(sidebar\)/);
assert.match(sidebarScrollCss,/\.home-sidebar\s*\{[^}]*height: 100dvh;[^}]*overflow: visible;/);
assert.match(sidebarScrollCss,/\.home-workspaces-primary\s*\{[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*overscroll-behavior-y: contain;/);
assert.match(sidebarScrollCss,/\.home-workspaces-primary > \*\s*\{\s*flex-shrink: 0;/);
assert.match(sidebarScrollCss,/\.home-workspaces-secondary\s*\{[^}]*flex: 0 0 auto;/);
assert.match(sidebarScrollCss,/scrollbar-width: none/);
assert.match(sidebarScrollCss,/::-webkit-scrollbar[\s\S]*?display: none/);
assert.match(sidebarScrollCss,/\.home-shell--sidebar-collapsed:where\(:not\(\[data-sidebar-moving="true"\]\)\) .home-sidebar .home-ved-subnav\s*\{[^}]*position: fixed;/);
assert.match(sidebarScrollSource,/addEventListener\("wheel", wheel, \{ passive: false \}\)/);
assert.match(sidebarScrollSource,/nav\.scrollTop \+=/);
assert.match(sidebarScrollSource,/removeEventListener\("wheel", wheel\)/);
assert.match(tokens, /html:has\(body > \.home-shell\[data-accent-area\]\)\s*\{\s*background: var\(--ui-theme-page\)/);
assert.match(sharedHeaders,/\.mp-products-header:hover\s*\{\s*background: var\(--ws-surface-hover\)/);
assert.doesNotMatch(sharedHeaders,/\.mp-products-header[^{\n]*:focus-within/);
assert.match(sharedHeaders,/\.mp-products-header > :is\(\.ozon-products-toggle, \.wb-products-toggle, \.ym-products-toggle\)\s*\{\s*background: transparent/);
console.log("PASS workspace independent sidebar scrolling, full canvas background and complete product-header hover");

const tableScrollCss = read("app/workspace-unified-tables.css");
for (const selector of [".ozon-products-scroll",".wb-products-scroll",".ym-products-table-shell",".sku-list-table-scroll",".ozf-financial-scroll",".unit-table-scroller",".ved-registry-scroll",".tasks-table-scroll",".logs-table-viewport",":has(> table)"]) {
  assert.ok(tableScrollCss.includes(selector), "Shared table scrollport: "+selector);
}
assert.match(tableScrollCss,/--panda-table-scroll-size: 10px/);
assert.match(tableScrollCss,/--panda-table-scroll-track: var\(--ui-theme-chrome\)/);
assert.match(tableScrollCss,/@supports selector\(::-webkit-scrollbar\)/);
assert.match(tableScrollCss,/::-webkit-scrollbar-thumb\s*\{\s*background: var\(--panda-table-scroll-thumb\)/);
assert.match(tableScrollCss,/scrollbar-color: var\(--panda-table-scroll-thumb\) var\(--panda-table-scroll-track\)/);
for (const [file, cls] of [["app/ozon/ozon-reference.css",".ozon-products-scroll"],["app/wildberries/wb-products-table.css",".wb-products-scroll"],["app/sku-list/sku-list.css",".sku-list-table-scroll"]]) {
  assert.ok(!read(file).includes(cls+"::-webkit-scrollbar"),file+" no competing scrollbar colors");
}
const fbo = read("app/ozon/OzonFboSupplyClient.tsx");
const fboPage = read("app/ozon/supplies/page.tsx");
assert.doesNotMatch(fbo,/Автосоздание поставок FBO|Сначала тест показывает потребность|Маршрут: МСК ФБС|<WorkspaceCollapsiblePanel/);
assert.match(fbo,/<section className="section ozon-fbo-supply-section" aria-label="Формирование поставок FBO">/);
assert.doesNotMatch(fbo,/<h1|ozon-fbo-supply-head/);
assert.match(fbo,/void runPreview\(\)/);
assert.match(fboPage,/<OzonFboSupplyClient/);
assert.match(fboPage,/<PageHeader variant="ozon" title="Поставки FBO"/);
assert.doesNotMatch(fboPage,/ozon-fbo-page-header-space/);
assert.ok(fbo.indexOf('"ozon-fbo-supply-facts"') < fbo.indexOf('className="ozon-fbo-supply-actions"'));
assert.match(supplies,/<RefreshIcon className=\{refreshing \? styles.refreshSpinning : undefined\}/);
const refreshIcon=read("app/ui/RefreshIcon.tsx");
assert.match(refreshIcon,/M3 12a9 9 0 0 1 15\.36-6\.36L21 8/);
assert.match(refreshIcon,/M21 12a9 9 0 0 1-15\.36 6\.36L3 16/);
assert.match(refreshIcon,/M21 3v5h-5/);
assert.match(refreshIcon,/M3 21v-5h5/);
console.log("PASS shared table scrollbars, permanent FBO section and symmetrical supply refresh glyph");

const commonFinance = read("app/components/finance/finance-workspace.css");
const orderSchemes = read("app/components/finance/order-fulfillment.css");
const financeCharts = read("app/components/finance/bi-charts.css");
for (const market of ["ozon","wildberries","yandex-market"]) {
  const page=read("app/"+market+"/financier/page.tsx");
  assert.match(page,/ozf-workspace-finance/);
  assert.match(page,/components\/finance\/finance-workspace\.css/);
}
assert.match(commonFinance,/\.ozf-kpi-grid\s*\{[^}]*grid-template-columns: repeat\(auto-fit/);
assert.match(commonFinance,/\.ozf-kpi\.ozf-good/);
assert.match(commonFinance,/\.ozf-kpi\.ozf-bad/);
assert.match(commonFinance,/\.bi-switches button\[aria-pressed="true"\]\s*\{[^}]*color: var\(--button-text\)/);
assert.match(commonFinance,/\.ozf-collapsible-register > summary:hover/);
assert.match(orderSchemes,/\.ozf-scheme-panel\s*\{[^}]*background:var\(--ws-surface\)/);
assert.doesNotMatch(orderSchemes,/#142638|#101d30|#e7f2ff|#37c98e/);
assert.match(financeCharts,/\.bi-structure-modal\s*\{[^}]*background:var\(--ws-surface\)/);
const wbFin=read("app/wildberries/financier/WbFinancierClient.tsx");
assert.ok(wbFin.indexOf('<OrderFulfillmentPanels market="wb"') < wbFin.indexOf('<FinancePanel kind="summary" id="wb-finance-main"'));
assert.match(wbFin,/className="ozf-kpi-grid"/);
assert.match(wbFin,/id="wb-unallocated"/);
assert.match(read("app/yandex-market/financier/YandexFinancierClient.tsx"),/reportActions=\{/);
assert.match(read("app/yandex-market/financier/YandexFinanceTable.tsx"),/\{reportActions\}/);
assert.match(read("app/components/finance/WbAdvertisingCharts.tsx"),/className="ozf-kpi-grid"/);
console.log("PASS transient sales-header hover and one three-market finance presentation contract");

const skuFit = read("app/sku-list/sku-list.css");
assert.match(skuFit,/\.sku-list-page:has\(\.sku-list-table-scroll\):not\(:has\(\.sku-new-section \[aria-expanded="true"\]\)\)/);
assert.match(skuFit,/height: 100dvh;/);
assert.match(skuFit,/\.sku-list-table-scroll\s*\{\s*flex: 1 1 0;\s*height: auto;\s*min-height: 160px;\s*max-height: none;\s*overflow: auto;/);
const fboStyle = read("app/ozon/ozon-reference.css");
assert.doesNotMatch(fboStyle,/ozon-fbo-page-header-space/);
assert.match(fboStyle,/\.ozon-fbo-supply-facts\s*\{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\) minmax\(235px, 1.5fr\)/);
for (const [market,label] of [["ozon","FBO"],["wildberries","FBW"],["yandex-market","FBY"]]) {
  assert.match(read("app/"+market+"/supplies/page.tsx"),new RegExp('<PageHeader[^>]*title="Поставки '+label+'"'));
}
assert.match(commonFinance,/\.ozf-filters label > :is\(select, input[^\n]+button\[data-workspace-field\]\)[\s\S]*?height: var\(--ui-control-height-compact\);\s*min-height: var\(--ui-control-height-compact\);\s*padding-block: 0;/);
console.log("PASS viewport-fit SKU, restored supply titles, uniform finance filter controls");

assert.ok(skuFit.includes('.home-shell:has(.sku-list-page .sku-list-table-scroll):not(:has(.sku-list-page .sku-new-section [aria-expanded="true"])) > .home-main'), "Viewport rule must use valid non-nested :has selectors");
assert.doesNotMatch(skuFit,/\.home-shell:has\(\.sku-list-page:has\(/);

const viewportScroll = read("app/workspace-unified-tables.css");
assert.match(viewportScroll,/html:has\(body > \.home-shell\[data-accent-area\]\)::?-webkit-scrollbar\s*\{/);
assert.match(viewportScroll, /--panda-table-scroll-thumb: var\(--ui-theme-muted\)/);
assert.match(viewportScroll,/\.home-shell\[data-accent-area\] \{ scrollbar-color: auto; \}/);
const classicUnitStyle = read("app/unit-economics/unit-economics.css");
const pilotUnitStyle = read("app/unit-economics/unit-economics-pilot.css");
assert.match(classicUnitStyle,/\.unit-button:hover:not\(:disabled\),\.unit-external:hover\{background:var\(--ws-surface-hover\)/);
assert.doesNotMatch(classicUnitStyle,/\.unit-gear:hover[^{}]*\{[^}]*var\(--unit-accent\)/);
assert.doesNotMatch(pilotUnitStyle,/outline:2px solid #37c98e/);
assert.match(pilotUnitStyle,/\.unit-pilot-green\{color:#37c98e!important\}/);
const motionTokens = read("app/ui/tokens.css");
assert.match(motionTokens,/--ui-sidebar-motion-duration: 240ms/);
assert.match(motionTokens,/--ui-panel-motion-duration: 700ms/);
assert.match(motionTokens,/--ui-panel-motion-easing: cubic-bezier\(0\.4, 0, 0\.2, 1\)/);
assert.match(shell,/beginSidebarMotion\(shell\)/);
assert.match(read("app/sidebar-collapse.css"),/grid-template-columns var\(--ui-sidebar-motion-duration\) var\(--ui-panel-motion-easing\)/);
assert.match(read("app/sku-list/SkuListTabsClient.tsx"), /className="sku-list-summary"/);
for (const file of ["app/HomeMarketplaceCards.tsx","app/components/finance/BiChart.tsx"]) {
  const source = read(file);
  assert.match(source,/observeWorkspaceGeometry\(/);
  assert.match(source,/geometry\.dispose\(\)/);
  assert.doesNotMatch(source,/new ResizeObserver\(/);
}
// Deterministic test of the actual TS module with controlled frame/timer queues.
const motionSource = read("app/ui/sidebar-motion.ts");
const motionModule = {exports:{}};
const motionJs = require("typescript").transpileModule(motionSource,{compilerOptions:{module:require("typescript").ModuleKind.CommonJS,target:require("typescript").ScriptTarget.ES2022}}).outputText;
let idSeq=0, measured=0, resizeCallback, disconnected=false;
const frames=new Map(),timers=new Map();
const eventWindow=new EventTarget();
Object.assign(eventWindow,{
 matchMedia:()=>({matches:true}),
 getComputedStyle:()=>({getPropertyValue:()=>"240ms"}),
 setTimeout:fn=>{timers.set(++idSeq,fn);return idSeq;},
 clearTimeout:id=>timers.delete(id),
 requestAnimationFrame:fn=>{frames.set(++idSeq,fn);return idSeq;},
 cancelAnimationFrame:id=>frames.delete(id)
});
class FakeResizeObserver {
 constructor(fn){resizeCallback=fn;}
 observe(){}
 disconnect(){disconnected=true;}
}
new Function("module","exports","window","ResizeObserver",motionJs)(motionModule,motionModule.exports,eventWindow,FakeResizeObserver);
const motionApi=motionModule.exports;
const mockShell=Object.assign(new EventTarget(),{dataset:{}});
const target={closest:()=>mockShell,getBoundingClientRect:()=>({width:800,height:400}),clientWidth:800,clientHeight:400,scrollLeft:0,scrollTop:0,scrollWidth:800,scrollHeight:400};
const flushFrames=()=>{const work=[...frames.values()];frames.clear();work.forEach(fn=>fn());};
const geometry=motionApi.observeWorkspaceGeometry(target,[target],()=>{measured++;});
resizeCallback();resizeCallback();flushFrames();assert.equal(measured,1);
let cancelMotion=motionApi.beginSidebarMotion(mockShell);
assert.equal(mockShell.dataset.sidebarMoving,"true");
for(let i=0;i<20;i++){resizeCallback();flushFrames();}
assert.equal(measured,1,"No expensive measurements during motion");
cancelMotion();cancelMotion=motionApi.beginSidebarMotion(mockShell);
assert.equal(timers.size,1,"Rapid reversal cancels the old timer");
const ended=new Event("transitionend");Object.defineProperty(ended,"propertyName",{value:"grid-template-columns"});
mockShell.dispatchEvent(ended);flushFrames();
assert.equal(measured,2,"Exactly one final measurement");
resizeCallback();flushFrames();assert.equal(measured,2,"Late ResizeObserver notification with identical geometry is ignored");
target.scrollTop=20;geometry.request();flushFrames();assert.equal(measured,3,"Actual scroll changes are still measured");
assert.equal(mockShell.dataset.sidebarMoving,undefined);
assert.equal(timers.size,0);
cancelMotion=motionApi.beginSidebarMotion(mockShell);
for(const fn of [...timers.values()])fn();flushFrames();
assert.equal(measured,4,"Fallback completes without transitionend");
geometry.dispose();resizeCallback();flushFrames();
assert.equal(measured,4);assert.equal(disconnected,true);
eventWindow.matchMedia=()=>({matches:false});
motionApi.beginSidebarMotion(mockShell);assert.equal(mockShell.dataset.sidebarMoving,undefined);
console.log("PASS themed document scrollbar, nonsemantic unit hover and sidebar motion measurement coalescing");

const ratesPage=read("app/ozon/financier/settings/page.tsx");
const ratesEditor=read("app/ozon/financier/RatesEditorClient.tsx");
const ratesCss=read("app/ozon/financier/settings/finance-settings.css");
assert.match(ratesPage,/ozf-page ozf-workspace-finance ozf-settings-page/);
assert.match(ratesPage,/components\/finance\/finance-workspace\.css/);
assert.doesNotMatch(ratesEditor,/rates\.length\+" master_code"|filtered\.slice\(0,150\)/);
assert.match(ratesEditor,/<Button variant="secondary" className="ozf-rates-upload"/);
assert.match(ratesEditor,/fileInput\.current\?\.click\(\)/);
assert.match(ratesEditor,/type="file" accept="\.xlsx,\.xls" hidden disabled=\{!mayWrite \|\| busy\}/);
assert.match(ratesEditor,/if\(file\)void uploadWorkbook\(file\)/);
assert.match(ratesEditor,/action:"importWorkbook",rows,valid_from:effectiveDate/);
assert.match(ratesEditor,/action:"saveProduct",master_code:current.master_code/);
assert.match(ratesEditor,/\{filtered\.map\(r=>/);
assert.match(ratesCss,/\.ozf-missing-filter\s*\{[^}]*flex-direction: row;[^}]*align-items: center;/);
assert.match(ratesCss,/\.ozf-missing-filter > input\[type="checkbox"\]\s*\{[^}]*width: 16px;[^}]*height: 16px;[^}]*min-height: 0;/);
assert.match(ratesCss,/\.home-shell:has\(\.ozf-settings-page\) > \.home-main\s*\{[^}]*height: 100dvh;/);
assert.match(ratesCss,/\.ozf-rates > \.ozf-rates-scroll\s*\{[^}]*flex: 1 1 0;[^}]*max-height: none;/);
const enotCss=read("app/ui/enot-table.css");
assert.match(enotCss,/\.ozon-unlinked-table-shell, \.wb-unmapped-table-shell, \.yandex-unlinked-table-shell\)\s*\{[^}]*max-height: min\(56dvh, 640px\);[^}]*overflow: auto;[^}]*overscroll-behavior: contain;/);
assert.match(enotCss,/\.ozon-unlinked-table, \.wb-unmapped-table, \.yandex-unlinked-table\) th\s*\{[^}]*position: sticky;[^}]*top: 0;/);
for(const file of ["app/ozon/OzonUnlinkedProductsClient.tsx","app/WbUnmappedProductsTable.tsx","app/yandex-market/YandexUnlinkedProductsClient.tsx"]) assert.match(read(file),/tabIndex=\{0\}\s+role="region"\s+aria-label="Таблица товаров без ЕНОТ:/);
const vedNavCss=read("app/ved-nav.css");
assert.doesNotMatch(vedNavCss,/\.home-ved-nav-group:is\(:hover, :focus-within\)/);
assert.match(vedNavCss,/\.home-ved-nav-group\[data-sidebar-flyout-open="true"\] > \.home-ved-subnav\s*\{\s*display: flex;/);
assert.doesNotMatch(sidebarScrollSource,/\.home-ved-nav-group:is\(:hover, :focus-within\)/);
assert.match(sidebarScrollSource,/activeGroup\.removeAttribute\("data-sidebar-flyout-open"\)[\s\S]*?activeGroup = next;[\s\S]*?activeGroup\.setAttribute\("data-sidebar-flyout-open", "true"\)/);
console.log("PASS finance settings theme and viewport, scrollable ENOT tables, exclusive flyout selector");

{
 const ts=require("typescript");
 const code=ts.transpileModule(sidebarScrollSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 class MenuNode extends EventTarget {
   constructor(kind,parent=null){super();this.kind=kind;this.parent=parent;this.children=[];this.attrs=new Map();this.style={setProperty(){},removeProperty(){}};this.dataset={};this.scrollHeight=600;this.clientHeight=400;this.scrollTop=0;this.offsetHeight=180;parent?.children.push(this);}
   contains(n){return n===this||this.children.some(c=>c.contains(n));}
   closest(sel){
     const match={".home-shell":"shell",".home-ved-nav-group":"group",".home-ved-subnav":"flyout",".home-ved-subnav-link":"item",".home-workspaces-secondary":"footer"}[sel];
     return this.kind===match?this:this.parent?.closest(sel)??null;
   }
   querySelectorAll(sel){
     const match={".home-ved-nav-group":"group",".home-workspaces-primary":"nav",".home-ved-nav-parent > .home-workspace-link":"link",".home-ved-subnav":"flyout"}[sel];
     const result=[];for(const child of this.children){if(child.kind===match)result.push(child);result.push(...child.querySelectorAll(sel));}return result;
   }
   querySelector(sel){return this.querySelectorAll(sel)[0]??null;}
   getBoundingClientRect(){return {top:80,bottom:400,right:70};}
   setAttribute(k,v){this.attrs.set(k,v);}
   removeAttribute(k){this.attrs.delete(k);}
   getAttribute(k){return this.attrs.get(k)??null;}
   focus(){doc.activeElement=this;emit(sidebar,"focusin",this);}
 }
 const shellNode=new MenuNode("shell");let narrow=true;
 shellNode.classList={contains:()=>narrow};
 const sidebar=new MenuNode("sidebar",shellNode),nav=new MenuNode("nav",sidebar),outside=new MenuNode("outside",shellNode);
 const groups=Array.from({length:4},(_,i)=>{const group=new MenuNode("group",nav);const link=new MenuNode("link",group);const flyout=new MenuNode("flyout",group);flyout.id="subnav-"+i;const item=new MenuNode("item",flyout);return {group,link,flyout,item};});
 const doc=new EventTarget();doc.activeElement=null;
 let seq=0,modeChanged;const pending=new Map(),media=Object.assign(new EventTarget(),{matches:true});
 const win=Object.assign(new EventTarget(),{innerHeight:768,matchMedia:()=>media,requestAnimationFrame:fn=>{pending.set(++seq,fn);return seq;},cancelAnimationFrame:id=>pending.delete(id)});
 class MO{constructor(fn){if(!modeChanged)modeChanged=fn;}observe(){}disconnect(){}}
 function emit(receiver,name,target,relatedTarget=null,extras={}){
   const event=new Event(name,{cancelable:true});for(const [k,v] of Object.entries({target,relatedTarget,pointerType:"mouse",...extras}))Object.defineProperty(event,k,{value:v});receiver.dispatchEvent(event);return event;
 }
 function flush(){const jobs=[...pending.values()];pending.clear();jobs.forEach(fn=>fn());}
 const mod={exports:{}};
 new Function("require","module","exports","window","document","Element","MutationObserver",code)(id=>id==="./sidebar-motion"?{SIDEBAR_MOTION_END:"workspace-sidebar-motion-end"}:require(id),mod,mod.exports,win,doc,MenuNode,MO);
 const dispose=mod.exports.bindSidebarScroll(sidebar);
 const opened=()=>groups.filter(g=>g.group.getAttribute("data-sidebar-flyout-open")==="true").map(g=>groups.indexOf(g));
 const [ved,ozon,wb,ym]=groups;
 assert.deepEqual(opened(),[]);
 doc.activeElement=wb.link;emit(sidebar,"focusin",wb.link);emit(sidebar,"click",wb.link,null,{detail:1});flush();assert.deepEqual(opened(),[2]);
 // WB retains keyboard focus; hovering Ozon must replace it, not stack.
 emit(doc,"pointerover",ozon.link);flush();assert.deepEqual(opened(),[1]);assert.equal(wb.link.getAttribute("aria-expanded"),"false");
 emit(sidebar,"pointerout",ozon.link,ozon.item);emit(doc,"pointerover",ozon.item);assert.deepEqual(opened(),[1]);
 emit(sidebar,"pointerout",ozon.item,ym.link);emit(doc,"pointerover",ym.link);assert.deepEqual(opened(),[3]);
 emit(sidebar,"pointerout",ym.link,outside);assert.deepEqual(opened(),[]);
 emit(doc,"pointerover",ym.link);emit(doc,"pointerover",outside);assert.deepEqual(opened(),[],"Pointer-owned flyout closes even without pointerout");
 emit(sidebar,"focusin",ved.link);emit(doc,"pointerover",outside);assert.deepEqual(opened(),[0],"Keyboard-owned flyout is not dismissed by synthetic outside hover");doc.activeElement=ved.item;emit(sidebar,"focusin",ved.item);assert.deepEqual(opened(),[0]);
 emit(sidebar,"keydown",ved.item,null,{key:"Escape"});assert.deepEqual(opened(),[]);assert.equal(doc.activeElement,ved.link);
 emit(doc,"pointerover",wb.link);emit(doc,"pointerdown",outside);assert.deepEqual(opened(),[]);
 emit(doc,"pointerover",wb.link);emit(sidebar,"click",wb.item);assert.deepEqual(opened(),[]);
 emit(doc,"pointerover",ozon.link);narrow=false;modeChanged();assert.deepEqual(opened(),[]);assert.equal(ozon.link.getAttribute("aria-expanded"),null);
 emit(doc,"pointerover",ym.link);assert.deepEqual(opened(),[]);
 shellNode.dataset.sidebarMoving="true";narrow=true;modeChanged();
 emit(doc,"pointerover",ym.link);assert.deepEqual(opened(),[],"No flyout while the menu is narrowing");
 delete shellNode.dataset.sidebarMoving;modeChanged();
 emit(doc,"pointerover",ym.link);assert.deepEqual(opened(),[3]);
 // Every grouped parent opens on hover or keyboard focus in the narrow rail.
 emit(doc,"pointerover",outside);
 for(const g of [ved,ozon,wb,ym]) g.link.dataset.sidebarDisclosure="true";
 emit(doc,"pointerover",ozon.link);assert.deepEqual(opened(),[1]);
 emit(sidebar,"focusin",ozon.link);assert.deepEqual(opened(),[1]);
 emit(sidebar,"click",ozon.link,null,{detail:1});assert.deepEqual(opened(),[1]);
 emit(sidebar,"click",wb.link,null,{detail:0});assert.deepEqual(opened(),[2]);
 emit(sidebar,"click",ym.link,null,{detail:1});assert.deepEqual(opened(),[3]);
 emit(sidebar,"click",ym.item);assert.deepEqual(opened(),[]);
 narrow=false;modeChanged();assert.equal(ozon.link.getAttribute("aria-expanded"),"true");
 dispose();assert.deepEqual(opened(),[]);assert.equal(ym.link.getAttribute("aria-controls"),"subnav-3");
 console.log("PASS single collapsed flyout: retained focus, pointer crossing, VED, Escape, selection, mode changes and cleanup");
}

const publicRoutes=mpNav.MARKETPLACE_PAGE_ROUTES;
assert.equal(publicRoutes.length,20);
assert.equal(new Set(publicRoutes.map(r=>r.publicPath)).size,publicRoutes.length);
assert.equal(new Set(publicRoutes.map(r=>r.internalPath)).size,publicRoutes.length);
assert.equal(new Set(publicRoutes.map(r=>r.legacyPath)).size,publicRoutes.length);
assert.equal(new Set(publicRoutes.flatMap(r=>[r.publicPath,r.internalPath,r.legacyPath])).size,publicRoutes.length*3);
for(const {slug,routeCode} of mpNav.MARKETPLACES){
 for(const section of mpNav.marketplaceSections(slug)){
   const oldPath="/"+slug+"/"+section.path;
   const alias=mpNav.marketplaceHref(slug,section.path);
   const legacy="/"+section.path+"/"+routeCode;
   assert.equal(alias,"/"+section.path+"/"+slug);
   assert.equal(mpNav.publicMarketplacePath(legacy),alias);
   assert.equal(crumbs.canonicalWorkspacePath(legacy),oldPath);
   assert.equal(mpNav.marketplaceSectionForPath(slug,legacy),section.path);
   assert.deepEqual(crumbs.workspaceBreadcrumbs(legacy),crumbs.workspaceBreadcrumbs(alias));
   assert.equal(mpNav.publicMarketplacePath(oldPath),alias);
   assert.equal(mpNav.publicMarketplacePath(alias),alias);
   assert.equal(crumbs.canonicalWorkspacePath(alias),oldPath);
   assert.equal(mpNav.marketplaceSectionForPath(slug,alias),section.path);
   assert.deepEqual(crumbs.workspaceBreadcrumbs(alias),crumbs.workspaceBreadcrumbs(oldPath));
   assert.equal(crumbs.workspaceBreadcrumbs(alias).at(-1).href,alias);
   assert.ok(fs.existsSync(path.join(root,"app",slug,section.path,"page.tsx")));
   for(const other of mpNav.MARKETPLACES.filter(item=>item.slug!==slug)) assert.equal(mpNav.marketplaceSectionForPath(other.slug,alias),null);
 }
}
for(const {internalPath,publicPath,legacyPath} of publicRoutes){
 assert.equal(mpNav.canonicalMarketplacePath(publicPath),internalPath);
 assert.equal(mpNav.canonicalMarketplacePath(legacyPath),internalPath);
 assert.equal(mpNav.publicMarketplacePath(legacyPath),publicPath);
 assert.equal(mpNav.publicMarketplacePath(internalPath),publicPath);
 assert.ok(fs.existsSync(path.join(root,"app",internalPath.slice(1),"page.tsx")),internalPath);
}
assert.equal(mpNav.publicMarketplacePath("/ozon"),"/sales/ozon");
assert.equal(mpNav.publicMarketplacePath("/wildberries"),"/sales/wildberries");
assert.equal(mpNav.publicMarketplacePath("/yandex-market"),"/sales/yandex-market");
assert.equal(mpNav.publicMarketplacePath("/api/ozon/supplies"),"/api/ozon/supplies");
assert.equal(mpNav.canonicalMarketplacePath("/sales/999"),"/sales/999");
assert.equal(mpNav.canonicalMarketplacePath("/sales/1/unregistered"),"/sales/1/unregistered");
assert.equal(mpNav.canonicalMarketplacePath("/sales/ozon/unregistered"),"/sales/ozon/unregistered");
assert.equal(mpNav.marketplaceSectionForPath("wildberries","/supplies/wildberries/create"),"supplies");
assert.equal(mpNav.marketplaceSectionForPath("ozon","/financier/ozon/settings"),"financier");
for(const href of ["/financier/ozon/settings","/financier/1/settings","/ozon/financier/settings"])
 assert.deepEqual(crumbs.workspaceBreadcrumbs(href).map(c=>c.href),["/","/financier/ozon","/financier/ozon/settings"]);
for(const href of ["/supplies/wildberries/create","/supplies/2/create","/wildberries/fbw-supplies"])
 assert.deepEqual(crumbs.workspaceBreadcrumbs(href).map(c=>c.href),["/","/supplies/wildberries","/supplies/wildberries/create"]);
const nextConfig=loadTs("next.config.ts",{"./app/ui/marketplace-navigation":mpNav}).default;
(async()=>{
 const redirects=await nextConfig.redirects(),rewrites=await nextConfig.rewrites();
 assert.equal(rewrites.length,publicRoutes.length);
 assert.equal(new Set(redirects.map(r=>r.source)).size,redirects.length);
 for(const {internalPath,publicPath,legacyPath} of publicRoutes){
   for(const source of [internalPath,legacyPath])
     assert.ok(redirects.some(r=>r.source===source&&r.destination===publicPath&&r.permanent===false));
   assert.ok(rewrites.some(r=>r.source===publicPath&&r.destination===internalPath));
   assert.ok(!redirects.some(r=>r.source===publicPath));
   assert.ok(!rewrites.some(r=>r.source===internalPath||r.source===legacyPath));
 }
 for(const {slug} of mpNav.MARKETPLACES)
   assert.ok(redirects.some(r=>r.source==="/"+slug&&r.destination==="/sales/"+slug&&r.permanent===false));

 const {unstable_getResponseFromNextConfig,getRedirectUrl}=require("next/experimental/testing/server");
 for (const suffix of ["orders","orders/:id","commercial-offers","registry","registry/calculator","documents","references"]) {
   const path="/ved/"+suffix;
   const page=suffix.replace(":id","[id]")+"/page.tsx";
   assert.ok(read("app/ved/"+page).includes("export"),"Missing redirect target "+path);
   const bookmark = new URL("/"+suffix.replace(":id","abc-123")+"?from=ved&supplier=42","https://panda.invalid");
   const response = await unstable_getResponseFromNextConfig({url:bookmark.href,nextConfig});
   assert.equal(response.status,307);
   const target = new URL(getRedirectUrl(response),bookmark);
   assert.equal(target.pathname,"/ved"+bookmark.pathname);
   assert.equal(target.search,bookmark.search);
   assert.ok(redirects.some(r=>r.source==="/"+suffix && r.destination===path && !r.permanent));
   assert.ok(!redirects.some(r=>r.source===path));
   assert.equal(crumbs.canonicalWorkspacePath("/"+suffix),path);
   assert.equal(crumbs.canonicalWorkspacePath(path),path);
 }
 for (const source of ["/ved", "/ved-orders"])
   assert.ok(redirects.some(r=>r.source===source&&r.destination==="/ved/orders"));
 assert.ok(redirects.some(r=>r.source==="/ved-orders/:id"&&r.destination==="/ved/orders/:id"));
 assert.deepEqual(crumbs.workspaceBreadcrumbs("/ved/references").map(c=>c.label),["Главная","ВЭД","Справочник"]);
 assert.deepEqual(crumbs.workspaceBreadcrumbs("/ved/registry/calculator").map(c=>c.href),["/","/ved/orders","/ved/registry","/ved/registry/calculator"]);
 assert.equal(crumbs.procurementSection("/ved/orders/42","zakup"),"procurement-order");
 assert.doesNotMatch(shell,/titles*=/);

 assert.ok(![...redirects,...rewrites].some(r=>r.source.startsWith("/api")));
 console.log("PASS flat marketplace address registry, exact redirects/rewrites, breadcrumb and active route round trips");
})().catch(error=>{console.error(error);process.exitCode=1;});
const ymResults=read("app/yandex-market/financier/YandexFinanceTable.tsx");
const resultsPanel=read("app/components/finance/FinancePanel.tsx");
assert.match(resultsPanel,/useWorkspaceDisclosure\(true\)/);
assert.match(resultsPanel,/aria-expanded=\{expanded\} aria-controls=\{contentId\} onClick=\{toggle\}/);
assert.match(resultsPanel,/className="ozf-results-body" id=\{contentId\} hidden=\{!expanded\}/);
assert.match(resultsPanel,/<\/button>[\s\S]*className="ozf-report-actions">\{actions\}[\s\S]*className="ozf-results-body"/);
assert.match(commonFinance,/\.ozf-results-body\[hidden\]\s*\{ display: none; \}/);
assert.match(ymResults,/id="ymf-results" actions=\{<>[\s\S]*?\{reportActions\}[\s\S]*?className="ozf-kpi-grid"/);
for (const source of [ymResults,wbFin,read("app/ozon/financier/FinancierDetailTable.tsx")]) {
  assert.match(source,/<FinancePanel kind="summary"[\s\S]*?className="ozf-kpi-grid"[\s\S]*?<\/FinancePanel>\s*<FinanceDynamics overview[\s\S]*?<FinancePanel kind="products">\s*<div className="ozf-section-tools">[\s\S]*?ozf-financial-scroll/);
  assert.doesNotMatch(source,/mgr-kpis/);
  assert.match(source,/useAbcColumn\(sort\.key,/);
  assert.match(source,/showAbc \|\| key !== "abc"/);
  assert.match(source,/className="ozf-section-tools">\s*<input[^>]*[\s\S]*?<AbcToggle pressed=\{showAbc\} onToggle=\{toggleAbc\}/);
  assert.match(source,/<AbcRank value=/);
  assert.doesNotMatch(source,/Сортировка:|Финансовых операций:/);
}
const financeAbc=read("app/components/finance/FinanceAbc.tsx");
assert.match(financeAbc,/useFinanceState\("abc", false\)/);
assert.match(financeAbc,/if \(showAbc && sortKey === "abc"\) resetSort\(\)/);
assert.match(financeAbc,/aria-pressed=\{pressed\}[\s\S]*?>ABC-анализ<\/button>/);
assert.match(read("app/manager/Products.tsx"),/<AbcRank value=[\s\S]*?<AbcToggle pressed=/);
for (const rank of ["A","B","C"]) assert.ok(commonFinance.includes(".finance-abc-rank[data-rank="+rank+"]"));
const managerPage=read("app/manager/Manager.tsx");
assert.match(managerPage,/resumed\?\.period \?\? \{ from: shift\(yesterday, -6\), to: yesterday \}/);
assert.doesNotMatch(managerPage,/Нет сравнения|Скачать финрез XLSX/);
assert.match(managerPage,/>Скачать<\/button>/);
assert.doesNotMatch(read("app/manager/Products.tsx"),/<tfoot>|Итого по товарам/);
assert.doesNotMatch(managerPage,/FinancePanel|>Обновить<|Предварительные данные\.|<Chart key=/);
assert.match(managerPage,/mgr-results[\s\S]*?mgr-dates[\s\S]*?mgr-kpis[\s\S]*?<Chart [\s\S]*?mgr-products[\s\S]*?<Products /);
assert.match(managerPage,/loading && current && <span className="mgr-loading"/);
assert.match(managerPage,/!current && <p role="status">Формируем сводку/);
assert.match(read("app/manager/manager.css"),/\.mgr-scroll th:nth-child\(-n\+5\) > button \{ padding-inline-start: 10px;/);
assert.match(resultsPanel,/ozf-chart-controls[\s\S]*?<ChartSwitch [\s\S]*?bi-legend/);
assert.doesNotMatch(resultsPanel,/ozf-chart-caption|ozf-chart-note|<FinancePanel kind=\{stacked/);
assert.match(resultsPanel,/kind === "products"[\s\S]*?ozf-products-panel/);
assert.match(commonFinance,/\.ozf-products-panel > \.ozf-financial-scroll\s*\{[^}]*73dvh/);
assert.match(commonFinance,/\.ozf-chart-overview > \.bi-chart-viewport[\s\S]*?26dvh/);
const chinaClient=read("app/zakup/ChinaTransportPlanClient.tsx");
const chinaCss=read("app/zakup/china-transport-plan.css");
assert.match(chinaClient,/<ChoiceField variant="field" label="Фильтр потребности" value=\{only\} onChange=\{setOnly\}/);
assert.match(chinaClient,/value:"open",label:"Закуп и ближайшие 14 дней"/);
assert.match(chinaClient,/className="china-plan-scroll china-plan-demand-scroll" tabIndex=\{0\} role="region"/);
assert.match(chinaCss,/\.china-plan-filters\s*\{[^}]*flex-wrap: nowrap;/);
assert.match(chinaCss,/\.china-plan-demand-scroll\s*\{[^}]*max-height: min\(56dvh, 640px\);[^}]*overflow: auto;/);
assert.match(chinaCss,/\.china-plan-demand-scroll .china-plan-demand thead > tr > th\s*\{[^}]*position: sticky;[^}]*top: 0;/);
const chinaPage=read("app/zakup/page.tsx");
assert.match(chinaPage,/className="page zakup-reference-page china-transport-page"/);
assert.doesNotMatch(chinaPage+chinaClient,/<summary>(?:Снимки остатков|Сравнить варианты)<\/summary>/);
assert.doesNotMatch(chinaPage+chinaClient,/Снимки остатков|Сравнить варианты/);
assert.match(chinaCss,/\.china-plan-actions \.zakup-v2-action-controls\s*\{ align-items: flex-start; \}/);
assert.match(chinaCss,/\.china-plan-actions \.zakup-calc-info\s*\{ margin: 0; \}/);
assert.match(chinaCss,/\.china-plan-actions \.zakup-calc-info-trigger,\s*\.china-plan-actions \.zakup-calculate-form > \.primary-button\s*\{[^}]*height: var\(--ui-control-height\);/);
assert.match(chinaCss,/\.china-plan-panel progress\s*\{[^}]*cursor: default;[^}]*pointer-events: none;/);
assert.match(chinaClient,/<progress aria-label="Загрузка выбранного транспорта"/);
assert.match(chinaClient,/<Link className="china-plan-arrival-link" href=\{"\/ved\/orders\/" \+ entry.orderId\}>/);
assert.match(chinaCss,/\.china-plan-panel \.china-plan-arrival-link\s*\{\s*color: var\(--china-plan-accent\);/);
assert.match(chinaClient,/className="china-plan-panel china-plan-demand-panel"/);
assert.match(chinaPage,/className="china-plan-workspace"/);
assert.match(chinaCss,/html:has\(\.china-transport-page\) \{ scrollbar-gutter: stable; \}/);
assert.match(chinaCss,/\.china-plan-workspace > \.china-plan-demand-panel\s*\{[^}]*min-height: 144px;/);
assert.doesNotMatch(chinaCss,/zakup-products-toggle/);
assert.doesNotMatch(chinaCss,/overflow(?:-y)?: hidden/);
console.log("PASS collapsible Yandex article results, shared procurement controls, accessible disclosures, themed arrival links and viewport-fit demand scroll");

const ozonLayout=read("app/ozon/financier/ozon-finance-layout.css");
const ozonClient=read("app/ozon/financier/FinancierClient.tsx");
const ozonDetails=read("app/ozon/financier/FinancierDetailTable.tsx");
const schemeSource=read("app/components/finance/OrderFulfillmentPanels.tsx");
const metricSource=read("app/components/finance/FinanceDynamics.tsx");
assert.match(schemeSource,/ozf-scheme-panels--independent/);
assert.match(schemeSource,/market!=='ozon'&&<span className="ozf-scheme-action"/);
assert.match(schemeSource,/market!=='ozon'&&<a className="ozf-btn"/);
assert.match(schemeSource,/market==='ozon'\?<TableGridIcon\/>/);
const schemeCss=read("app/components/finance/order-fulfillment.css");
assert.match(schemeCss,/\.ozf-scheme-panels--independent\s*\{\s*align-items: start;/);
assert.match(schemeCss,/\.ozf-scheme-panels--independent \.ozf-scheme-panel\[open\]\s*\{ grid-column: auto;/);
assert.match(schemeCss,/\.ozf-scheme-panels--independent\s*\{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
assert.doesNotMatch(schemeSource,/⌃|⌄/);
assert.match(ozonClient,/<details className="ozf-panel ozf-collapsible-register ozf-unallocated-panel" id="ozf-unallocated">/);
assert.equal((ozonClient.match(/Контроль незаполненных данных ·/g)||[]).length,1);
assert.match(ozonClient,/ozf-missing-scroll" tabIndex=\{0\} role="region"/);
assert.match(ozonLayout,/\.ozf-collapsible-register > summary::before\s*\{ content: none; \}/);
assert.doesNotMatch(ozonClient,/ИИ-аудитор|className="ozf-ai"/);
assert.match(ozonLayout,/\.ozf-missing-scroll\s*\{[^}]*max-height: min\(48dvh, 480px\);[^}]*overflow: auto;/);
assert.doesNotMatch(ozonDetails,/Скрыть детализацию|ozf-pinned-article/);
assert.match(ozonDetails,/aria-haspopup="dialog"[\s\S]*?<dialog ref=\{articleDialog\}/);
assert.doesNotMatch(ozonDetails,/<tr[^>]+className="ozf-expanded-row"/);
assert.match(ozonLayout,/\.ozf-expanded-content table :is\(th,td\)\s*\{[^}]*position: static !important;[^}]*z-index: auto !important;/);
assert.match(ozonLayout,/table\.ozf-financial-table > thead > tr > th\s*\{[^}]*position: sticky;/);
assert.match(resultsPanel,/onClick=\{\(\) => onSwitch\(false\)\}>Показатели/);
assert.match(metricSource,/<FinanceChartPanel stacked=\{flow\}/);
const managerChart=read("app/manager/Chart.tsx");
assert.match(managerChart,/mgr-chart-bar[\s\S]*?<ChartSwitch stacked=\{stack\}[\s\S]*?className="bi-legend"/);
assert.doesNotMatch(managerChart,/FinanceChartPanel|ozf-chart-note|Автомасштаб|zero=/);
assert.match(managerChart,/<BiChart [\s\S]*?\bfit unit=/);
assert.deepEqual([...managerChart.split("const structure")[0].matchAll(/label: "([^"]+)"/g)].map(m=>m[1]),
  ["Выручка","Прибыль от продаж","Реклама","Заказы","Выкупы"]);
assert.match(metricSource,/type="checkbox" checked=\{metrics.includes\(k\)\}/);
assert.equal(metricSource.match(/fit=\{overview\}/g)?.length,2);
assert.doesNotMatch(metricSource,/Автомасштаб|zero=/);
assert.match(metricSource,/chosen.map\(key=>/);
assert.match(metricSource,/lineOnly label=/);
assert.match(metricSource,/metricKeys=\['orders','buyouts','revenue','profit','advertising'\]/);
assert.match(metricSource,/ozf-structure-legend/);
assert.match(ozonClient,/ozonSyncIndicators\(from,to,coverage\[statusKey\]/);
assert.match(ozonClient,/rememberCoverage\(json as FinanceReport\);received=true;/);
assert.match(ozonClient,/try\{await load\(true\)\}/);
assert.match(ozonClient,/if\(activeReportKey.current===key\)\{clearFinanceSeries\(\);setData\(json as FinanceReport\);\}/);
assert.match(ozonClient,/\{data&&<OrderFulfillmentPanels/);
assert.match(ozonClient,/\{data&&<FinancierDetailTable/);
assert.doesNotMatch(ozonClient,/data&&!busy&&!loading&&<OrderFulfillmentPanels/);
assert.match(read("app/zakup/ZakupProductsSectionClient.tsx"),/<TableGridIcon \/>/);
const zakupIconCss=read("app/zakup/zakup-layout-v2.css");
assert.match(zakupIconCss,/\.zakup-products-icon\s*\{[^}]*color: var\(--ws-icon\);[^}]*background: var\(--ws-blue-soft\);/);
const {ozonSyncIndicators}=loadTs("app/ozon/financier/sync-indicators.ts");
const cf="2026-12-01",ct="2026-12-09";
const full={from:cf,to:ct,synced_days:9,total_days:9,missing_days:[],ads_covered:true,ads_covered_days:9,background_jobs:[]};
const flags=(report,ads=null,checking=false,adsBusy=false,failure,adsFailure)=>ozonSyncIndicators(cf,ct,report,ads,checking,adsBusy,failure,adsFailure);
assert.equal(flags(full).finance.tone,"good");assert.equal(flags(full).advertising.tone,"good");
assert.equal(flags({...full,from:"2026-11-01"}).finance.tone,"neutral");
assert.equal(flags({...full,from:"2026-11-01"}).advertising.tone,"neutral");
const partial={...full,synced_days:8,missing_days:[ct],ads_covered:false,ads_covered_days:4};
assert.equal(flags(partial).finance.tone,"warning");assert.equal(flags(partial).advertising.tone,"warning");
assert.equal(flags({...partial,background_jobs:[{day:ct,status:"failed",last_error:"429"}]}).finance.tone,"bad");
assert.equal(flags(partial,{from:cf,to:ct,complete_days:4,expected_days:9,worker_phase:"ozon_global_quota"}).advertising.text,"Ограничение Ozon");
const received=flags(partial,{from:cf,to:ct,complete_days:9,expected_days:9}).advertising;
assert.equal(received.tone,"warning");
assert.equal(received.text,"Отчёты получены");
assert.match(received.detail,/4 \/ 9/);
assert.equal(flags(full,{from:cf,to:ct,complete_days:9,expected_days:9}).advertising.tone,"good");
assert.equal(flags(partial,{from:"2026-11-01",to:ct,complete_days:9,expected_days:9}).advertising.tone,"warning");
assert.equal(flags(undefined,null,false,false,"network","network").finance.tone,"bad");
assert.equal(flags(partial,null,false,false,undefined,"network").advertising.tone,"bad");
assert.equal(flags(full,null,true,true).finance.tone,"neutral");
console.log("PASS Ozon stable scheme disclosures, multiple independent metrics, scoped sticky headers, compact registries and period-aware synchronization indicators");

const dropRules=loadTs("app/ui/file-drop-rules.ts");
const xlsx={name:"Прайс.XLSX",type:"application/octet-stream"};
const png={name:"image.png",type:"image/png"};
assert.equal(dropRules.acceptsDroppedFile(xlsx,".xlsx,.xls"),true);
assert.equal(dropRules.acceptsDroppedFile(png,"image/*"),true);
assert.equal(dropRules.acceptsDroppedFile(png,".xlsx"),false);
assert.equal(dropRules.droppedFileError([xlsx,xlsx],".xlsx",false),"В это поле можно перетащить только один файл.");
assert.equal(dropRules.droppedFileError([xlsx,xlsx],".xlsx",true),"");
assert.ok(dropRules.droppedFileError([xlsx,png],".xlsx",true));
assert.ok(dropRules.droppedFileError([],"",true));
assert.equal(dropRules.resolveDropTarget(["a"],[]),"a");
assert.equal(dropRules.resolveDropTarget(["a","b"],[]),null);
assert.equal(dropRules.resolveDropTarget(["a","b"],["b"]),"b");
assert.equal(dropRules.resolveDropTarget(["a","b"],["a","b"]),null);
const dropSource=read("app/ui/WorkspaceFileDrop.tsx");
assert.match(dropSource,/querySelectorAll<HTMLInputElement>\('input\[type="file"\]'\)/);
assert.match(dropSource,/target.input.files=transfer.files/);
assert.match(dropSource,/target.input.dispatchEvent\(new Event\("change",\{bubbles:true\}\)\)/);
assert.match(dropSource,/event.stopPropagation\(\)/);
assert.match(dropSource,/aria-modal="true"/);
assert.match(dropSource,/target.input.matches\(":disabled"\)/);
assert.match(read("app/WorkspaceRouteFrame.tsx"),/<WorkspaceFileDrop key=\{pathname\}/);
for(const name of ["app/ozon/financier/RatesEditorClient.tsx","app/profile/ProfileAvatarUploader.tsx","app/VedOrderExcelImport.tsx","app/ved/commercial-offers/VedOfferUploadDialog.tsx"]){
  assert.match(read(name),/data-file-drop-zone=/,name);
}
const messenger=read("app/messenger/Messenger.tsx");
assert.match(dropSource,/closest\("\[data-custom-file-drop\]"\)/);
assert.match(messenger,/data-custom-file-drop=/);
assert.match(messenger,/Как файл[\s\S]*Как фото/);
assert.doesNotMatch(messenger, /<strong>\{message.sender_name\}<\/strong>/);
assert.match(messenger, /!continues && <Avatar/);
assert.match(messenger, /chat.preview_sticker \? "Стикер"/);
assert.match(messenger, /chat.is_group && chat.preview_sender/);
assert.match(messenger,/if \(!event.repeat\) send\(\)/);
assert.doesNotMatch(messenger,/type="submit"/);
const chatAttachments=loadTs("app/messenger/attachment.ts");
const documentRequest=chatAttachments.createMessageRequestId(true);
const photoRequest=chatAttachments.createMessageRequestId(false);
assert.equal(documentRequest[14],"8");
assert.equal(photoRequest[14],"4");
assert.equal(chatAttachments.isDocumentAttachmentPath("chat/sender/"+documentRequest),true);
assert.equal(chatAttachments.isDocumentAttachmentPath("chat/sender/"+photoRequest),false);
assert.equal(chatAttachments.isDocumentAttachmentPath("chat/sender/"+documentRequest+".png"),false);
assert.match(messenger,/client\.rpc\("workspace_messenger_hub",\{p_op:"send",p_args:\{[\s\S]*?request:message\.request[\s\S]*?filename:message\.attachment\?\.file\.name/);
assert.match(read("supabase/migrations/20261218170500_messenger_delivery_and_reads.sql"),
  /elsif op='send' then\s+data:=public\.workspace_chat_send_everyday\(cid,request_arg,val,args->>'filename'/);
assert.doesNotMatch(messenger,/workspace_chat_send_document/);
assert.equal(chatAttachments.chatAttachmentKind("report.png", "chat/sender/" + documentRequest), "file");
assert.equal(chatAttachments.chatAttachmentKind("photo.png", "chat/sender/" + photoRequest), "photo");
assert.match(read("app/messenger/AttachmentPreview.tsx"), /chatAttachmentKind\(fileName, path, asDocument\)/);
const supplyText=loadTs("app/ui/supply-issue-text.ts").supplyIssueText;
assert.equal(supplyText("Ozon отклонил черновик: CAN_NOT_CREATE_DRAFT: NOT_AVAILABLE_CLUSTERS"),"Кластер недоступен для поставки");
assert.equal(supplyText("HTTP 429"),"Маркетплейс ограничил частоту запросов");
assert.equal(supplyText("Нет доступного таймслота"),"Нет доступного таймслота");
assert.equal(supplyText(null,"Нет таймслота"),"Нет таймслота");
for(const name of ["app/ozon/OzonFboSupplyClient.tsx","app/wildberries/fbw-supplies/FbwSupplyWizard.tsx","app/yandex-market/YandexFbySupplyPlanner.tsx"]){
  assert.match(read(name),/<SupplyIssueList/,name);
}
const issueCss=read("app/ui/supply-issues.css");
assert.match(issueCss,/grid-template-columns:minmax\(135px, .7fr\) minmax\(0,2fr\) auto/);
assert.match(issueCss,/\.workspace-supply-issue > button \{ justify-self:end; \}/);
const heatmap=read("app/order-heatmap/HeatmapChart.tsx");
assert.match(heatmap,/load\(\{ \.\.\.draft, article: selection.article \}, "period"\)/);
assert.match(heatmap,/load\(\{ \.\.\.selection, article \}, "article"\)/);
assert.match(heatmap,/requestSource==="period"&&error&&<p role="alert"/);
assert.match(heatmap,/requestSource==="article"&&error&&<p role="alert"/);
assert.doesNotMatch(heatmap,/\{error && <p role="alert"/);
console.log("PASS Workspace file drop: native chooser, formats, disabled/modal/ambiguous targets; compact three-market supply warnings, contextual heatmap alerts, click-only marketplace menu");
