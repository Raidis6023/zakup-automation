const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const layoutSource = fs.readFileSync(path.join(root, "app/home-marketplace-layout.ts"), "utf8");
const output = ts.transpileModule(layoutSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = { exports: {} };
new Function("module", "exports", output)(mod, mod.exports);
const {
  METRIC_IDS, DEFAULT_SIZES, DEFAULT_SLOTS,
  CARD_HEIGHT, CARD_GAP, baseCardWidth, planCardLayout,
  assistantReserve, collides, resizeCardRectangle, dropCard, resizeTile, pixelStyle,
} = mod.exports;

const boardWidth = 1840;
const boardHeight = 680;
const viewportWidth = 1920;
const baseWidth = baseCardWidth(boardWidth);

function checkLayout(layout) {
  assert.ok(layout, "card layout must be feasible");
  const reserve = assistantReserve(boardWidth, boardHeight, viewportWidth);
  for (const id of METRIC_IDS) {
    const card = layout[id];
    assert.ok(card.width >= mod.exports.minimumCardWidth(baseWidth), id + " width below legible minimum");
    assert.ok(card.height >= CARD_HEIGHT, id + " height cannot drop below original");
    assert.ok(card.x >= 0 && card.y >= 0);
    assert.ok(card.x + card.width <= boardWidth + .5);
    assert.ok(card.y + card.height <= boardHeight + .5);
    assert.equal(collides(card, reserve), false, id + " must not cover panda");
    for (const other of METRIC_IDS) {
      if (other === id) continue;
      assert.equal(collides(card, layout[other], CARD_GAP - .01), false,
        id + " must not overlap " + other);
    }
  }
}

const start = planCardLayout(DEFAULT_SLOTS, DEFAULT_SIZES,
  boardWidth, boardHeight, viewportWidth);
checkLayout(start);
assert.deepEqual(METRIC_IDS.map(id => start[id].y), [0, 0, 0, 0]);
assert.deepEqual(METRIC_IDS.map(id => start[id].width), [baseWidth, baseWidth, baseWidth, baseWidth]);

const { chartBounds, slotPosition, migrateSlot, minimumCardWidth, ROW_STEP } = mod.exports;
assert.equal(migrateSlot(3), DEFAULT_SLOTS["yandex-market"]);
assert.deepEqual(slotPosition(migrateSlot(5),baseWidth), { x: baseWidth + CARD_GAP, y: CARD_HEIGHT + CARD_GAP });
assert.equal(slotPosition(1,baseWidth).x,(baseWidth + CARD_GAP)/4);
assert.equal(ROW_STEP,(CARD_HEIGHT + CARD_GAP)/4);
assert.equal(minimumCardWidth(760),380);
const narrow = planCardLayout(DEFAULT_SLOTS, {...DEFAULT_SIZES,all:{widthUnits:.5,height:CARD_HEIGHT}},
  boardWidth,boardHeight,viewportWidth);
checkLayout(narrow);
assert.equal(narrow.all.width,240);
const floating = chartBounds({x:boardWidth,y:boardHeight,width:500,height:260},{width:boardWidth,height:boardHeight});
assert.equal(floating.x + floating.width,boardWidth);
assert.equal(floating.y + floating.height,boardHeight);
assert.ok(collides(floating,assistantReserve(boardWidth,boardHeight,viewportWidth)));
assert.ok(collides(chartBounds(start.all,{width:boardWidth,height:boardHeight}),start.all));

const expanded = {
  ...DEFAULT_SIZES,
  all: { widthUnits: 1.6, height: 216 },
};
const resized = planCardLayout(DEFAULT_SLOTS, expanded,
  boardWidth, boardHeight, viewportWidth);
checkLayout(resized);
assert.ok(resized.all.width > start.all.width);
assert.equal(resized.all.height, 216);
assert.ok(METRIC_IDS.some(id => id !== "all" && resized[id].y > 0),
  "legacy overlapping preferences still recover on a smaller monitor");

const swapped = { ...DEFAULT_SLOTS, all: DEFAULT_SLOTS.wildberries, wildberries: 0 };
checkLayout(planCardLayout(swapped, DEFAULT_SIZES,
  boardWidth, boardHeight, viewportWidth));
assert.equal(planCardLayout(DEFAULT_SLOTS, DEFAULT_SIZES, 0, 100, viewportWidth), null);


const ozonOriginal = start.ozon;
const leftExpanded = resizeCardRectangle(
  ozonOriginal, "left", -90, 0, baseWidth, boardWidth, boardHeight,
);
assert.equal(leftExpanded.x, ozonOriginal.x - 90);
assert.equal(leftExpanded.width, ozonOriginal.width + 90);
assert.equal(leftExpanded.x + leftExpanded.width, ozonOriginal.x + ozonOriginal.width,
  "resizing left must preserve the opposite (right) edge");
const board = {width:boardWidth,height:boardHeight,viewportWidth};
const others = [start.all,start.wildberries,start["yandex-market"]];
const snapshot = structuredClone(others);
assert.deepEqual(resizeTile(ozonOriginal,"left",-90,0,others,board),ozonOriginal);
assert.deepEqual(resizeTile(ozonOriginal,"right",500,0,others,board),ozonOriginal);
const lower = {...ozonOriginal,y:300};
const blocked = resizeTile(lower,"top-right",100,-250,[start.ozon],board);
assert.equal(blocked.y,CARD_HEIGHT+CARD_GAP);
assert.ok(blocked.width>lower.width);
assert.equal(blocked.y+blocked.height,lower.y+lower.height);
assert.deepEqual(dropCard(ozonOriginal,{x:4,y:1},others,board),ozonOriginal);
const free = dropCard(ozonOriginal,{x:85,y:240},others,board);
assert.ok(Math.hypot(free.x-85,free.y-240)<16);
assert.deepEqual(others,snapshot);
checkLayout({...start,ozon:free});

// A half-sized card plus the gutter is wider than two of the old slots.
const wide = {width:3120,height:1100,viewportWidth:3440};
const half = {x:0,y:0,width:baseCardWidth(wide.width)/2,height:CARD_HEIGHT};
const from = {...half,x:1800};
const beside = dropCard(from,{x:391.75,y:3},[half],wide);
assert.equal(beside.x,half.width+CARD_GAP);
assert.equal(beside.y,0);
assert.deepEqual(dropCard(from,{x:half.width-8,y:0},[half],wide),beside);
const stop = resizeTile(half,"right",900,0,[{...half,x:760}],wide);
assert.equal(stop.width,760-CARD_GAP);
assert.equal(dropCard(from,{x:2600,y:890},[half],wide),from);
const corner = resizeTile({...half,x:1900,y:700},"bottom-right",700,280,[],wide);
assert.equal(collides(corner,assistantReserve(3120,1100,3440)),false);
for (const ratio of [1,1.25,1.5,2]) {
  const px = pixelStyle({...half,x:783.5,y:37.5},{left:12.5,top:2.25,ratio});
  for (const value of [px.left+12.5,px.top+2.25,px.width,px.height])
    assert.ok(Math.abs(value*ratio-Math.round(value*ratio))<1e-8);
}

const originallyLower = { ...ozonOriginal, y: 175 };
const topExpanded = resizeCardRectangle(
  originallyLower, "top", 0, -55, baseWidth, boardWidth, boardHeight,
);
assert.equal(topExpanded.y, 120);
assert.equal(topExpanded.height, CARD_HEIGHT + 55);
assert.equal(topExpanded.y + topExpanded.height,
  originallyLower.y + originallyLower.height,
  "resizing top must preserve bottom edge");
const topSizes = {
  ...DEFAULT_SIZES,
  ozon: { widthUnits: 1, height: topExpanded.height },
};
const topOrigins = {
  ozon: { x: topExpanded.x / boardWidth, y: topExpanded.y / boardHeight },
};
checkLayout(planCardLayout(
  DEFAULT_SLOTS, topSizes, boardWidth, boardHeight, viewportWidth,
  topOrigins,
));
const minLeft = resizeCardRectangle(
  ozonOriginal, "left", 10000, 0, baseWidth, boardWidth, boardHeight,
);
assert.equal(minLeft.width, baseWidth);
const minTop = resizeCardRectangle(
  originallyLower, "top", 0, 10000, baseWidth, boardWidth, boardHeight,
);
assert.equal(minTop.height, CARD_HEIGHT);

const homepage = fs.readFileSync(path.join(root, "app/page.tsx"), "utf8");
const component = fs.readFileSync(path.join(root, "app/HomeMarketplaceCards.tsx"), "utf8");
const css = fs.readFileSync(path.join(root, "app/home.css"), "utf8");
assert.doesNotMatch(homepage, /sku-list|SeptemberRows|OctoberRows/);
assert.match(homepage, /homeWidgets\(await workScope\(\)\)/);
for (const expected of [
  '<PeriodPicker variant="card"', "PERIOD_STORAGE_KEY", "SIZES_STORAGE_KEY", "onPointerDown",
  "home-marketplace-resize-handle", "useHomeReports",
]) assert.ok(component.includes(expected), "missing interaction: " + expected);
assert.doesNotMatch(component, /home-marketplace-month-menu|<select/);
assert.ok(css.includes(".home-marketplace-period-control"));
assert.doesNotMatch(component, /<DateField/);
for (const side of ["top", "left", "bottom", "right", "top-left", "top-right", "bottom-left", "bottom-right"]) {
  assert.ok(css.includes(".home-marketplace-resize-handle--" + side), "missing resize edge " + side);
  assert.ok(component.includes('["' + side + '"'), "missing React resize control " + side);
}
assert.ok(css.includes("overflow: clip !important"), "tile must never show native scrollbars");
assert.ok(css.includes("content: none !important"), "remove decorative resize corners");
assert.ok(css.includes("font-variant-numeric: tabular-nums"));

require.extensions[".ts"] = (mod, filename) => {
  mod._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
};
const { initialPeriods, restorePeriods, requestsFor, cardSummary, chartDays } = require("../app/home-finance");
const { periodLabels, orderedRange, quickPeriods } = require("../app/home-period");
const { periodError, reportSummary } = require("../app/manager/report");
const yesterday = "2026-12-21";
const current = { from: "2026-12-15", to: yesterday };
const previous = { from: "2026-11-22", to: "2026-12-01" };
const stored = { yesterday, periods: { ozon: previous } };
assert.deepEqual(restorePeriods(yesterday, stored).ozon, previous);
assert.deepEqual(restorePeriods(yesterday, stored).all, current);
assert.deepEqual(restorePeriods(yesterday, stored.periods).ozon, current);
for (const range of Object.values(restorePeriods("2026-12-22", stored))) {
  assert.deepEqual(range, { from: "2026-12-16", to: "2026-12-22" });
}
assert.deepEqual(orderedRange(yesterday, current.from), current);
assert.deepEqual(periodLabels(current), { full: "15–21 декабря 2026", short: "15–21 дек. 2026", numeric: "15.12–21.12.2026" });
assert.equal(periodLabels(previous).full, "22 нояб. – 1 дек. 2026");
assert.equal(periodLabels(orderedRange(yesterday, yesterday)).full, "21 декабря 2026");
assert.equal(periodLabels({ from: "2025-12-25", to: "2026-01-10" }).numeric, "25.12.2025–10.01.2026");
assert.equal(quickPeriods(yesterday).find(p => p.label === "7 дней").from, current.from);
for (const to of ["2024-02-28", "2024-02-29", "2026-12-31"]) {
  for (const { from } of quickPeriods(to)) assert.equal(periodError({ from, to }, to), "");
}
const periods = initialPeriods(yesterday, { ozon: { from: "2026-02-30", to: yesterday } });
assert.deepEqual(periods.ozon, current);
assert.equal(requestsFor(periods, yesterday).size, 3);
assert.equal(periodError({ from:"2025-12-21", to:yesterday }, yesterday), "");
for (const invalid of [{from:"2025-12-20",to:yesterday}, {from:yesterday,to:"2026-12-22"}, {from:yesterday,to:"2026-12-20"}]) {
  assert.ok(periodError(invalid, yesterday));
  assert.equal(requestsFor({...periods,all:invalid,ozon:invalid},yesterday).size,2);
}
const different = initialPeriods(yesterday, { ozon: previous });
const requests = requestsFor(different, yesterday);
assert.equal(requests.size, 4);
const results = new Map();
for (const [key,{market,period}] of requests) {
  const revenue = period.from === previous.from ? 50 : {ozon:200,wb:100,yandex:100}[market];
  const profit = market === "wb" ? -10 : revenue * .3;
  results.set(key, { market, totals: { revenue, profit }, items: [{profit}], adjustment: 0 });
}
assert.deepEqual([...requestsFor(periods,yesterday,["wildberries"]).values()].map(q=>q.market), ["wb"]);
const point = n => ({day:current.from,v:{revenue:n,profit:-n,orders:2,buyouts:1,advertising:n/2}});
for (const report of results.values()) report.daily=[point(report.totals.revenue)];
assert.equal(chartDays("all",current,results),null);
const days=chartDays("all",current,results,[point(200)]);
assert.equal(days.length,7);
assert.equal(days[0].v.revenue,400);
assert.equal(days[0].v.profit,-400);
assert.equal(days[0].v.orders,6);
assert.equal(days[0].v.buyouts,3);
assert.equal(days[0].v.advertising,200);
assert.equal(days[1].v.revenue,null);
assert.equal(chartDays("all",current,results,[])[0].v.revenue,null);
assert.equal(chartDays("wildberries",current,results)[0].v.orders,2);
assert.equal(chartDays("yandex-market",previous,results),null);
const summary = id => cardSummary(id, different[id], results);
assert.equal(summary("ozon").revenue,50);
assert.equal(summary("wildberries").profit,-10);
assert.equal(summary("yandex-market").revenue,100);
assert.deepEqual(summary("all"),{revenue:400,profit:80,note:""});
const wb = [...results.keys()].find(k => k.startsWith("wb:"));
results.get(wb).totals.profit = null;
results.get(wb).items.push({profit:null});
results.get(wb).adjustment = -2;
assert.equal(summary("all").profit, reportSummary([...results.values()].slice(0,3)).coverage.partial);
assert.equal(summary("all").profit,78);
assert.equal(summary("all").note,"");
assert.deepEqual(summary("wildberries"),{revenue:100,profit:-12,note:""});
const partial = new Map([...results].map(([key, report]) => [key, {
  ...report, totals: {...report.totals, profit:null}, items:[...report.items,{profit:null}],
}]));
for (const id of METRIC_IDS) {
  const card = cardSummary(id, different[id], partial);
  assert.equal(card.profit,summary(id).profit);
  assert.equal(card.note,"");
}
results.get(wb).incomparable=["revenue"];
assert.equal(summary("all").profit,null);
assert.equal(summary("all").note,"Неполные данные");
results.delete(wb);
assert.equal(summary("all"),"loading");
results.set(wb,"failed");
assert.equal(summary("all"),"failed");
assert.equal(summary("ozon").profit,15);
console.log("PASS homepage: independent finance periods, shared totals, missing data, resizing and layout");

const { homeChartScale } = require("../app/home-chart-scale");
const { chartGrid } = require("../app/components/finance/chart-grid");
const mixed = homeChartScale([40000, null, -35000], "₽");
assert.equal(mixed.zero, mixed.y(0) / 100);
assert.equal(homeChartScale([0, 10, null], "₽").zero, undefined);
assert.equal(homeChartScale([-100, -10, null], "₽").zero, undefined);
const gridAt = (height, left, right) => chartGrid([0, .5, 1], height, left, right);
assert.deepEqual(gridAt(246, mixed.zero).regular.map(t => t.at), [0, 1]);
assert.equal(gridAt(240, .5, .5).zeros.length, 1);
assert.equal(gridAt(240, .5, .52).zeros.every(z => z.split), true);
assert.equal(gridAt(240, undefined, .75).zeros[0].left, false);
assert.equal(gridAt(240, .6).regular.length, 3);
assert.equal(gridAt(110, .6).regular.length, 2);
assert.deepEqual(gridAt(110, .98).regular.map(t => t.at), [0, .5]);
const ozonSales = homeChartScale([720000, 1149600, null, 978400], "₽");
assert.ok(ozonSales.y(1149600) > 0 && ozonSales.y(1149600) < 10);
assert.ok(ozonSales.y(720000) > 90 && ozonSales.y(720000) < 100);
assert.equal(ozonSales.labels.length, 3);
assert.ok(ozonSales.labels.every(label => label.endsWith("₽")));
const orders = homeChartScale([1072, 1662, 1301], "шт.");
assert.equal(orders.labels.length, 3);
assert.ok(orders.labels.every(label => label.endsWith("шт.")));
assert.ok(orders.y(1072) - orders.y(1662) > 80);
assert.equal(homeChartScale([null, NaN, Infinity], "₽"), null);
assert.ok(homeChartScale([-150, -90], "₽").y(-90) < 10);
assert.ok(homeChartScale([150, -90], "₽").y(0) > 0);
assert.ok(homeChartScale([0, 100], "₽").labels.at(-1).startsWith("0"));
assert.ok(homeChartScale([82, 82], "шт.").y(82) === 50);
assert.ok(Number.isFinite(homeChartScale([0], "шт.").y(0)));
for (const unit of ["₽", "шт."]) {
  const narrow = homeChartScale([1000000, 1000002], unit);
  assert.equal(new Set(narrow.labels).size, 3);
  assert.ok(narrow.labels.every(label => label.endsWith(unit)));
}
console.log("PASS auto-scaled homepage charts, units, gaps, negative and constant values");
