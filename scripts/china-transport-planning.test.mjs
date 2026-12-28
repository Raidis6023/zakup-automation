import assert from "node:assert/strict";
import { payloadLimit, cargoWarning, cargoWeight, forecast, planDispatch, recommendDispatch, salesRate, vehicles } from "../lib/procurement/china-plan.ts";

for (const v of vehicles) {
 const limit=payloadLimit(v.id);
 assert.equal(limit,v.id==="container"?22000:20000);
 for(const kg of [20000,20001,20600,22000,22001])assert.equal(cargoWeight([{cartons:1,kg}],limit).overweight,kg>limit);
}
assert.match(cargoWarning(20600,22000),/600.*1.400/);
const today = "2026-12-09";
const base = {
  id: "p", enot: "A00001", article: "ABC", name: "Товар",
  stock: 0, cartonUnits: 10, cartonM3: 1, cartonKg: 10, weeks: [70, 70, 70, 70], arrivals: [],
};

assert.equal(salesRate([70, 70, 21, 21]).adjustment, 0);
assert.equal(salesRate([70, 70, 21, 21], true).adjustment, -0.1);
assert.equal(salesRate([70, 70, 100, 100]).adjustment, 0.1);
assert.equal(salesRate([0, 0, 0, 4]).rate, 4 / 28);
assert.equal(forecast(350, 10, [{ day: 50, units: 500 }], 100).firstGap.end, 49);
assert.equal(forecast(350, 10, [{ day: 50, units: 500 }], 100).loss, 150);

const plans = recommendDispatch(today, [base]);
assert.equal(plans.best.vehicle.id, "container");
assert.equal(plans.current[0].volume, 68);
assert.equal(plans.current[1].volume, 80);
assert.equal(plans.current[2].volume, 80);
assert.equal(plans.current[0].lines[0].need, 900);

const held = planDispatch(today,[{...base,arrivals:[{kind:"supplier",day:null,units:400}]}],vehicles[0]).lines[0];
assert.equal(held.need,500);
assert.equal(held.firstGap.start,0);
const arrived = planDispatch(today,[{...base,arrivals:[{kind:"bridge",day:null,units:1200}]}],vehicles[0]).lines[0];
assert.equal(arrived.firstGap.start,120);
assert.equal(arrived.need,600);
assert.equal(arrived.product.stock,0);

const withLateOrder = planDispatch(today, [{
  ...base, stock: 1000, arrivals: [{ day: "2027-05-08", units: 500 }],
}], vehicles[0]);
assert.equal(withLateOrder.lines[0].need, 500);
assert.equal(withLateOrder.lines[0].dueDay, 10);

const below = recommendDispatch(today, [{ ...base, cartonM3: 0.6 }]);
assert.equal(below.best, null);
assert.equal(below.current[0].volume, 54);

const ready = planDispatch(today, [{
  ...base, cartonUnits: 200, cartonM3: 14.5,
}], vehicles[0]);
assert.equal(ready.volume, 58);

const splitProduct = { ...base, cartonM3: 1.2 };
const first = planDispatch(today, [splitProduct], vehicles[0]);
const second = planDispatch(today, [splitProduct], vehicles[0], 0, first);
assert.ok(second.lines[0].need < first.lines[0].need);
assert.ok(first.volume <= 68 && second.volume <= 68);
const heavy = { ...base, cartonKg: 20, cartonM3: 0.05, cartonUnits: 1, weeks: [140,140,140,140] };
for (const vehicle of vehicles) {
  const plan = planDispatch(today, [heavy, { ...base, id: "s", seasonal: true },
    { ...base, id: "no", cartonKg: 0 }], vehicle);
  assert.equal(plan.lines.length, 2);
  assert.equal(plan.lines[0].cartons, 1000);
  assert.equal(plan.lines[1].cartons, 0);
  assert.equal(plan.volume, 50);
  const mixed = planDispatch(today, [heavy, { ...base, id:"b", cartonKg: 3.2345 }], vehicle);
  assert.ok(mixed.volume <= vehicle.capacity);
  assert.ok(!cargoWeight(mixed.lines.map(l => ({cartons:l.cartons,kg:l.product.cartonKg}))).overweight);
}
assert.equal(cargoWeight([{cartons:1000,kg:20}]).overweight,false);
assert.equal(cargoWeight([{cartons:1000,kg:20},{cartons:1,kg:0.0001}]).overweight,true);
assert.equal(cargoWeight([{cartons:1,kg:0}]).missing,1);
console.log("PASS Закуп Китая: медиана, дефицит, пороги, коробность и последовательные отправки");
