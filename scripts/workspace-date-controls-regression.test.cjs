"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const get = file => fs.readFileSync(path.join(root, file), "utf8");
const shared = get("app/ui/WorkspaceDateFields.tsx");
const css = get("app/ui/WorkspaceDateFields.module.css");
for (const component of ["DateField", "TimeField", "DateTimeField", "ChoiceField"]) {
  assert.ok(shared.includes("export function " + component), "Missing shared " + component);
}
assert.ok(shared.includes("Asia/Krasnoyarsk"), "Today and time must use Krasnoyarsk");
assert.ok(shared.includes("createPortal"), "Date popup must avoid table clipping");
assert.ok(shared.includes('aria-label="Предыдущий месяц"'), "Calendar must navigate backward");
assert.ok(shared.includes('aria-label="Следующий месяц"'), "Calendar must navigate forward");
assert.ok(shared.includes('role="listbox"'), "Year/month must expose listbox");
assert.ok(css.includes("background: var(--picker-accent)"), "Selected dates use shared accent");
assert.ok(css.includes("var(--ws-surface"), "Calendar follows theme tokens");
const targets = [
  "app/tasks/TaskComposer.tsx",
  "app/tasks/Workspace.tsx",
  "app/messenger/Hub.tsx",
  "app/ozon/financier/OzonRowRates.tsx",
  "app/ved/references/VedTariffEditor.tsx",
  "app/components/finance/KeywordAnalyticsClient.tsx",
  "app/VedProductionPanel.tsx",
  "app/ozon/financier/RatesEditorClient.tsx",
  "app/wildberries/financier/WbFinancierClient.tsx",
  "app/ved/commercial-offers/VedOfferUploadDialog.tsx",
  "app/ved/registry/calculator/VedCalculator.tsx",
  "app/yandex-market/financier/YandexFinanceTable.tsx",
  "app/ved/registry/calculator/VedCalculatorWorkspace.tsx",
  "app/ved/registry/calculator/VedWholeOfferCalculator.tsx",
];
for (const file of targets) {
  const content = get(file);
  assert.ok(content.includes("DateField"), file + " must use shared calendar");
  assert.ok(!content.includes('type="date"'), file + " must not open native browser calendar");
}
const messaging = get("app/messenger/Hub.tsx");
assert.equal(messaging.match(/<DateTimeField localTime/g)?.length, 2, "Schedule and reschedule use local time");
assert.doesNotMatch(messaging, /type="datetime-local"/);
assert.match(get("app/tasks/TaskComposer.tsx"), /<TimeField/);
const notes = get("app/tasks/TasksBoard.tsx");
assert.ok(notes.includes("<DateTimeField"), "Notes must use shared date/time");
assert.ok(!notes.includes('type="datetime-local"'), "Native date/time control remains");
const quick = get("app/HomeQuickNoteModal.tsx");
assert.ok(quick.includes("<TimeField"), "Header notes must use shared time picker");
assert.ok(!quick.includes('type="time"'), "Native time picker remains");
for (const file of [
  "app/ozon/financier/FinancierClient.tsx",
  "app/yandex-market/financier/YandexFinancierClient.tsx",
  "app/wildberries/financier/WbFinancierClient.tsx",
  "app/sku-list/SkuListTabsClient.tsx",
  "app/manager/Manager.tsx",
]) {
  const source = get(file);
  assert.equal(source.match(/<PeriodPicker\b/g)?.length, 1, file);
  assert.match(source, /<PeriodPicker[^>]*period=\{period\}[^>]*onChange=\{setPeriod\}/);
  assert.doesNotMatch(source, /<DateField[^>]*value=\{(?:from|to)\}|type="date"/);
}
const picker = get("app/ui/PeriodPicker.tsx");
assert.match(picker, /\[left, right\]\.map/);
assert.match(picker, /if \(start\) return onChange\(orderedRange\(start, day\)\)/);
const header = get("app/HomeHeaderActions.tsx");
assert.ok(header.includes('target.closest("[data-workspace-picker-popup]")'),
  "Header note modal must stay open when using the portaled time picker");
// Hour selection remains local until a minute is selected. Avoids an immediate
// saved-note RPC, which briefly disables the selector and closes its popup.
const timePanel = shared.slice(shared.indexOf("function TimePanel("), shared.indexOf("export function TimeField("));
assert.ok(timePanel.includes("onClick={() => setHour(h)}"), "Hour selection must not persist or close");
assert.ok(timePanel.includes('onPick(hour + ":" + m); onDone();'), "Minute click commits and closes");
assert.ok(!timePanel.includes('onPick(h + ":" + minute)'), "Hour click must not trigger server change");
const workspaceShell = get("app/WorkspaceShell.tsx");
const workspaceCss = get("app/workspace-reference-shell.css");
assert.ok(workspaceShell.includes('pathname === "/" ? " home-shell--dashboard"'), "Dashboard height only on homepage");
assert.match(workspaceCss, /\.home-shell--dashboard > \.home-main\s*\{[^}]*height: 100dvh;/s, "Dashboard main fits viewport");
assert.match(workspaceCss, /\.home-shell--dashboard \.home-marketplace-board\s*\{[^}]*height: auto;[^}]*min-height: 0;/s, "Board flexes inside viewport");
assert.ok(workspaceCss.includes("@media (min-width: 801px) and (min-height: 471px)"), "Short/mobile screens retain scrolling");
console.log("PASS Time selection: hour stays open, minute commits; homepage avoids unnecessary scrolling");
console.log("PASS Unified calendars/time: theme, navigation, 13 date modules, notes and SKU month/year");

assert.match(shared,/variant = "inline"/);
assert.match(shared,/variant\?: "inline" \| "field"/);
assert.match(shared,/data-workspace-field="date"/);
assert.match(css,/\.choiceTrigger\.fieldTrigger\s*\{[^}]*height: var\(--ui-control-height-compact\);[^}]*border: 1px solid var\(--ws-border/);
const heatmap = get("app/order-heatmap/HeatmapChart.tsx");
assert.match(heatmap,/<ChoiceField variant="field" value=\{draft.zone\}/);
assert.doesNotMatch(get("app/sku-list/SkuListTabsClient.tsx"),/<ChoiceField variant="field"/);
assert.match(get("app/order-heatmap/heatmap.module.css"),/\.filters \.field > button\[data-workspace-field\]\s*\{[^}]*height: var\(--ui-control-height-compact\)/);
console.log("PASS framed standalone timezone and equal finance/heatmap picker geometry, unchanged inline SKU chips");
