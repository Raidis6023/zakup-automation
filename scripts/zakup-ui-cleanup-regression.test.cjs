"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root,file),"utf8");
const page = read("app/zakup/page.tsx");
const info = read("app/zakup/ZakupCalculationInfo.tsx");
assert.match(page, /title="Китай — расчёт потребности"/);
assert.doesNotMatch(page, /description="Тестовый режим/);
assert.doesNotMatch(page, /orderDescription|zakup-v2-order-description/);
assert.doesNotMatch(page, /decisionDescription|zakup-v2-decision-description/);
assert.doesNotMatch(page, /className="card-label">Решение по транспорту/);
assert.match(page, /<ChinaTransportPlanClient/);
assert.match(read("app/zakup/ChinaTransportPlanClient.tsx"), /Сформировать заказ/);
assert.doesNotMatch(page+read("app/zakup/ZakupLegacyPage.tsx"), /<ZakupCalculateButton/);
assert.match(page,/await refreshDemand/);
assert.match(page,/Источники данных/);
assert.match(read("app/zakup/ChinaTransportPlanClient.tsx"),/canOrder\s*&&\s*<Button/);
assert.match(page, /Последний расчёт:/);
assert.doesNotMatch(page, /Потребность по товарам и кубатура транспорта рассчитываются вместе/);
assert.doesNotMatch(page, /Подтверждённые продажи|zakup-confirmed-period/);

const section = read("app/zakup/ZakupProductsSectionClient.tsx");
const products = read("app/zakup/ZakupProductsTableClient.tsx");
const style = read("app/zakup/zakup-layout-v2.css");
assert.doesNotMatch(section, /zakup-products-toggle-subtitle|\{subtitle\}/);
assert.doesNotMatch(page, /subtitle="Отдельный список/);
assert.doesNotMatch(products, /Продажи за 28 дней, остатки в штуках/);
assert.match(style, /\.zakup-products-header:hover[\s\S]*?background: var\(--panda-table-hover/);
assert.match(style, /\.zakup-products-header \.zakup-products-toggle:hover\s*\{\s*background: transparent/);
assert.match(style, /\.zakup-products-view-toolbar\s*\{[\s\S]*?justify-content: flex-start/);
assert.match(products, /className="zakup-products-view-tabs" role="group"/);
assert.match(products, /aria-label="Отображение товаров"/);
assert.match(products, /Без разбивки/);
assert.match(products, /По маркетплейсам/);
assert.match(products, /aria-pressed=\{!showBreakdown\}/);
assert.match(products, /aria-pressed=\{showBreakdown\}/);
assert.match(products, /useState\(false\)/);
assert.match(products, /function changeView\(next: boolean\)/);
assert.doesNotMatch(products, /toggleBreakdown|Скрыть разбивку по маркетплейсам|Показать разбивку по маркетплейсам/);
assert.match(style, /\.zakup-products-view-tab\[aria-pressed="true"\]/);
assert.match(style, /--panda-table-selected/);
assert.match(info, /<dl>[\s\S]*?<\/dl>/);
assert.doesNotMatch(info, /<p>/);
for (const [name,content] of [["app/zakup/page.tsx",page],["app/zakup/ZakupCalculationInfo.tsx",info],["app/zakup/ZakupProductsSectionClient.tsx",section],["app/zakup/ZakupProductsTableClient.tsx",products],["app/zakup/ChinaTransportPlanClient.tsx",read("app/zakup/ChinaTransportPlanClient.tsx")]]) {
  const compiled = ts.transpileModule(content,{fileName:name,reportDiagnostics:true,compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX
  }});
  const errors=(compiled.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error);
  assert.equal(errors.length,0,name+": "+errors.map(e=>e.messageText).join("; "));
}
console.log("PASS Закуп UI: справка без подвала, без серых описаний, расчёт и кнопка заказа сохранены");

async function verifyCartonSnapshot() {
  const script = ts.transpileModule(read("lib/procurement/china-data.ts"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const admin = {
    rpc: async () => ({ data: { row: { weeks: [1, 2, 3, 4], arrivals: [], cartonKg: "4.35", seasonal: true } }, error: null }),
    from(table) {
      if (table==="enot_archive") return { select:()=>({is:()=>({order:async()=>({data:[{master_code:"ARCH01"}]})})}) };
      assert.equal(table, "china_calculation_items");
      return { select: () => ({ eq: (field, run) => {
        assert.equal(field, "calculation_run_id");
        assert.equal(run, "snapshot");
        return { in: async (id, values) => {
          assert.equal(id, "id");
          assert.deepEqual(values, ["row"]);
          return { data: [{ id: "row", units_per_carton: 30, transport_carton_volume_m3: 0.075 }], error: null };
        } };
      } }) };
    },
  };
  const exports = {};
  new Function("require", "exports", script)(name => {
    if(name==="../enot-archive"){
      const helpers={};
      new Function("exports", ts.transpileModule(read("lib/enot-archive.ts"), {
        compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
      }).outputText)(helpers);
      return helpers;
    }
    assert.equal(name, "@/lib/supabase/admin");
    return { createAdminClient: () => admin };
  }, exports);
  const [product] = await exports.readChinaPlanProducts("snapshot", [{
    calculation_item_id:"old",master_code:"ARCH01",offer_id:"Архив",physical_stock:0,
  },{
    calculation_item_id: "row", master_code: "Q12345", offer_id: "Товар", physical_stock: 1,
  }]);
  assert.equal(product.cartonUnits, 30);
  assert.equal(product.cartonM3, 0.075);
  assert.equal(product.cartonKg, 4.35);
  assert.equal(product.seasonal, true);
  console.log("PASS Закуп: вложимость и кубатура берутся из снимка даже при отсутствии полей в дашборде");
}

verifyCartonSnapshot().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
