"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = file => fs.readFileSync(path.join(__dirname,"..",file),"utf8");
assert.match(read("app/analytics/new-products/page.tsx"), /<UnitEconomicsPilotClient\s*\/>/);
const searchFiles = [
  "app/manager/Products.tsx",
  "app/sku-list/SkuListTabsClient.tsx",
  "app/ved/registry/VedRegistryTable.tsx",
  "app/stocks/StocksClient.tsx",
  "app/VedOrderAddItemsDialog.tsx",
  "app/admin/logs/LogsClient.tsx",
  "app/wildberries/financier/WbFinancierClient.tsx",
  "app/yandex-market/financier/YandexFinanceTable.tsx",
  "app/ozon/financier/FinancierDetailTable.tsx",
  "app/ozon/financier/RatesEditorClient.tsx",
  "app/unit-economics/UnitEconomicsPilotClient.tsx",
  "app/unit-economics/TariffTablesClient.tsx",
  "app/ved/references/VedTariffEditor.tsx",
  "app/unit-economics/VedUnitEconomicsLive.tsx",
  "app/wildberries/fbw-supplies/FbwSupplyWizard.tsx"
];
for (const file of searchFiles) {
  const source = read(file);
  assert.ok(source.includes("workspace-search-field"), file+": shared search icon class missing");
}
const sku = read("app/sku-list/SkuListTabsClient.tsx");
assert.ok(!sku.includes("sku-list-search-heading"), "SKU search caption should be removed");
assert.ok(!sku.includes('placeholder="Например, артикул'), "SKU search must not show placeholder prose");
assert.ok(sku.includes("aria-label=\"Поиск товара в списке артикулов\""), "Search remains accessible");
assert.ok(sku.includes("onChange={event => setSearchQuery(event.target.value)}"), "SKU search stays functional");
const page = read("app/sku-list/page.tsx");
assert.ok(!page.includes("Финансовые показатели по артикулам маркетплейсов с привязкой к ЕНОТ."), "Remove redundant SKU subtitle");
const registry = read("app/ved/registry/VedRegistryTable.tsx");
assert.ok(!registry.includes("Например, RCAB-AVD26828-1"), "Registry must have an icon, not an example");
assert.ok(registry.includes("onChange={event=>setSearch(event.target.value)}"), "Registry search stays functional");
const header = read("app/WorkspaceShell.tsx");
const workspaceSearch = read("app/ui/WorkspaceSearch.tsx");
assert.ok(workspaceSearch.includes('aria-label="Поиск по разделам"') && workspaceSearch.includes('event.code === "KeyK"'));
assert.match(header, /className="workspace-topbar-path"[\s\S]*?<Breadcrumbs/);
assert.match(read("app/HomeHeaderActions.tsx"), /<WorkspaceSearch \/>/);
assert.ok(!header.includes("Поиск по сотрудникам, доступам, настройкам..."), "Admin header placeholder removed");
assert.ok(!header.includes("Поиск по товарам, SKU, документам, разделам..."), "Work header placeholder removed");
const theme = read("app/workspace-unified-champagne.css");
assert.ok(theme.includes(".home-shell input.workspace-search-field"), "Search icon shared across pages");
assert.ok(theme.includes('html[data-theme="dark"] .home-shell input.workspace-search-field'), "Search icon respects dark theme");
assert.ok(theme.includes("stroke='%23655b51'") && theme.includes("stroke='%23b9b0a4'"), "Use the brand icon colors");
const unitStyles = read("app/unit-economics/unit-economics.css");
assert.match(unitStyles, /\.unit-toolbar-right input[^{}]*\{[^}]*background:\s*var\(--ws-surface\)/,
  "The shared unit search styles set a background color");
const searchIconRule = theme.match(/\.home-shell input\.workspace-search-field\s*\{([^}]+)\}/)?.[1] ?? "";
for (const [property, expected] of [
  ["background-image", /url\([^)]+\)\s*!important/],
  ["background-repeat", /no-repeat\s*!important/],
  ["background-position", /12px center\s*!important/],
  ["background-size", /18px 18px\s*!important/],
]) {
  assert.match(searchIconRule, new RegExp(property + ":\\s*" + expected.source),
    property + " must override the unit toolbar background shorthand");
}
for (const file of ["app/login/LoginForm.tsx", "app/tasks/TasksBoard.tsx"]) {
  assert.ok(read(file).includes("placeholder="), "Non-search form hints must stay untouched: "+file);
}
console.log("PASS Global search icons: 15 search modules, two themes, preserved handlers, clean SKU header");

assert.match(header, /pathname !== "\/" && pathname !== "\/admin" && \(/, "Home has no self breadcrumb");
assert.match(workspaceSearch, /link\.querySelector\("\.home-ved-subnav-label"\)/);
assert.doesNotMatch(workspaceSearch, /link\.textContent\?\.trim\(\)/, "Icon text cannot become a section name");
assert.doesNotMatch(workspaceSearch, /\.slice\(0,\s*12\)/, "Every sidebar destination is searchable");
assert.match(workspaceSearch, /canonicalWorkspacePath\(href\) === currentPath/);
assert.match(workspaceSearch, /aria-current="page" aria-disabled="true"/);
assert.match(workspaceSearch, /workspace-search-close[\s\S]*?<svg viewBox="0 0 24 24"/);
const shellCss = read("app/workspace-shell.css");
assert.match(shellCss, /\.workspace-search-results\s*\{[^}]*overflow-y: auto;/);
const logoCss = read("app/workspace-theme-polish.css");
assert.match(logoCss, /\.workspace-panda-horizontal\s*\{[^}]*justify-content: center;[^}]*width: max-content;/);
const railCss = read("app/sidebar-emerald.css");
assert.match(railCss, /\.home-workspace-link \.home-workspace-label\s*\{[^}]*position: absolute;[^}]*inset-inline-start: var\(--sidebar-label-start\);/);
assert.match(railCss, /\.home-shell--sidebar-collapsed:where\(:not\(\[data-sidebar-moving="true"\]\)\)[^{]*\.home-workspace-link\s*\{[^}]*inline-size: var\(--sidebar-compact-size\);/);
assert.doesNotMatch(railCss, /transition: clip-path/);
const notify = read("app/HomeRightPanel.css");
assert.match(notify, /\.home-right-panel-content \.home-sync-notification-list\s*\{[^}]*overflow: visible;/);
assert.match(read("app/HomeRightPanel.tsx"), /className="home-right-panel-content"/);
assert.match(read("app/sku-list/sku-list.css"), /\.sku-list-search input\.workspace-search-field:focus\s*\{[^}]*outline: 0;[^}]*box-shadow: none;/);
const transport = read("app/zakup/ChinaTransportPlanClient.tsx");
const transportCss = read("app/zakup/china-transport-plan.css");
const summary = transport.slice(transport.indexOf('className="china-plan-summary"'), transport.indexOf('className="china-plan-panel china-plan-demand-panel"'));
assert.doesNotMatch(summary, /Исключено из автоматического закупа|Не хватает данных о весе|filter=missing/);
assert.match(summary, /weight\.overweight/);
for (const label of ["Рекомендация", "Заполняемость", "Свободно", "Под риском"]) assert.ok(summary.includes(label));
assert.match(summary, /className="china-plan-fill"[\s\S]*?<progress aria-label="Загрузка выбранного транспорта"/);
assert.match(summary, /volume\(selectedVolume\) \+ " \/ " \+ capacity/);
assert.match(summary, /volumeMissing/);
assert.match(summary, /updatedLoss != null/);
assert.doesNotMatch(summary, /loadLabel\(|<span>Фура<\/span>|<span>Контейнер<\/span>/);
assert.doesNotMatch(transport, /Сравнить варианты|Укладка по габаритам не проверена/);
assert.match(summary, /china-plan-fill[\s\S]*?<strong>\{selected \? volume\(selectedVolume\)[\s\S]*?<ChoiceField[\s\S]*?<progress[\s\S]*?вне отправки \{outsideLines\} ЕНОТ/);
assert.match(transportCss, /\.china-plan-actions \.zakup-calc-info-panel\s*\{[^}]*inset-inline-start: 0;[^}]*inset-inline-end: auto;/);
assert.match(sku, /useSkuCatalogPhotos\(\)/);
assert.match(sku, /productPhoto\(row\)/);
assert.match(sku, /productPhoto\(preview, true\)/);
const photoSource = read("lib/products/catalog-photo-urls.ts");
const ts = require("typescript");
const photoCode = ts.transpileModule(photoSource, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const photoApi = {};
new Function("exports", photoCode)(photoApi);
const photos = {};
photoApi.addPhotoUrls(photos, "ENOT1", ["https://cdn.example/a.jpg", "javascript:alert(1)", "https://cdn.example/b.jpg", "https://cdn.example/a.jpg"]);
photoApi.addPhotoUrls(photos, "ENOT1", ["https://cdn.example/c.jpg"]);
assert.deepEqual(photos.ENOT1, ["https://cdn.example/a.jpg","https://cdn.example/b.jpg","https://cdn.example/c.jpg"]);
assert.deepEqual(photoApi.yandexPhotoUrls({offer:{pictures:["https://cdn.example/a.jpg"],mediaFiles:{pictures:[{url:"https://cdn.example/b.jpg"}]}}}), ["https://cdn.example/a.jpg","https://cdn.example/b.jpg"]);
assert.deepEqual(photoApi.photoUrls(["http://bad.example/x", "data:image/png;base64,abc", "https://user:pass@example.com/x"]), []);
const photoRoute = read("app/api/sku-list/photos/route.ts");
const catalog = read("lib/products/catalog-photos.ts");
assert.match(photoRoute, /skuListUser\(\)/);
assert.match(photoRoute, /values\.length > 80/);
assert.match(catalog, /\.in\("master_code", codes\)/);
assert.match(catalog, /owners\.size === 1/);
assert.match(catalog, /content-api\.wildberries\.ru\/content\/v2\/get\/cards\/list/);
assert.match(catalog, /api-seller\.ozon\.ru\/v3\/product\/info\/list/);
assert.match(catalog, /yandexPhotoUrls\(row\.raw_data\)/);
assert.match(sku, /!catalogPhotos.failed.has\(url\)/);
assert.match(catalog, /\.in\("offer_id", yandexIds\)/);
assert.deepEqual(photoApi.yandexPhotoUrls({pictures:[{url:"https://cdn.example/c.jpg"}]}), ["https://cdn.example/c.jpg"]);
assert.match(read("app/sku-list/SkuProductPhoto.tsx"), /data-ready=\{ready\}/);
console.log("PASS redesign: centered navigation, complete section search, notification flow, stable procurement controls and exact catalog photo fallbacks");
