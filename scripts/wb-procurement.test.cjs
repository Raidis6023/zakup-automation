const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  calculateAverageDailySales, normalizeWarehouseRemains, getPhysicalWarehouseStocks,
  calculateNeed, calculateProcurementBySku,
} = require("../lib/wb/procurement.ts");

function orders(nmId, count, warehouseType = "Склад WB", isCancel = false) {
  return Array.from({ length: count }, () => ({
    nmId, supplierArticle: "Товар " + (nmId - 1000), isCancel, warehouseType,
    warehouseName: warehouseType === "Склад WB" ? "Склад WB РФ" : warehouseType,
  }));
}
function sample() {
  return [
    ...orders(1001, 10), ...orders(1001, 2, "Склад WB", true),
    ...orders(1001, 3, "Склад продавца"), ...orders(1002, 4),
  ];
}
function stock(nmId, total, first, second, extra = {}) {
  const quantities = { "Всего находится на складах": total, Коледино: first, ...extra };
  if (second) quantities.Электросталь = second;
  return {
    vendorCode: "Товар " + (nmId - 1000), nmId, barcode: String(nmId - 1000).repeat(13),
    techSize: "0", volume: 1,
    warehouses: Object.entries(quantities).map(([warehouseName, quantity]) => ({ warehouseName, quantity })),
  };
}

test("WB • FBW за два дня без отмен и заказов со склада продавца", () => {
  const sales = calculateAverageDailySales(sample(), 2);
  for (const [id, count, daily] of [[1001, 10, 5], [1002, 4, 2]]) {
    const row = sales.find(item => item.nmId === id);
    assert.equal(row.ordersCount, count);
    assert.equal(row.dailySales, daily);
  }
});

test("WB • физические склады без итогов и товаров в пути", () => {
  const raw = stock(1001, 500, 150, 250, {
    "Склад WB РФ": 100, "В пути до получателей": 25, "В пути возвраты на склад WB": 5,
  });
  const warehouses = getPhysicalWarehouseStocks(normalizeWarehouseRemains([raw]));
  assert.equal(warehouses.length, 2);
});

for (const [qty, daily, expected] of [[200,5,0], [20,5,150], [100,5,100], [100,0,0], [150,5,50], [50,5,150]]) {
  test(`WB • остаток ${qty}, продажи ${daily} в день, потребность ${expected}`, () => {
    assert.equal(calculateNeed(qty, daily).need, expected);
  });
}

test("WB • итог закупа по SKU, включая остатки без продаж и сортировку", () => {
  const result = calculateProcurementBySku(sample(), [
    stock(1001, 20, 8, 12), stock(1002, 100, 40, 60), stock(1003, 10, 10),
  ], 2);
  assert.equal(result[0].nmId, 1001);
  assert.equal(result[0].ordersCount, 10);
  assert.equal(result[0].totalStock, 20);
  for (const [id, daily, days, need] of [[1001,5,4,150], [1002,2,50,0], [1003,0,null,0]]) {
    const row = result.find(item => item.nmId === id);
    assert.equal(row.dailySales, daily);
    assert.equal(row.daysOfStock, days);
    assert.equal(row.need, need);
  }
});
