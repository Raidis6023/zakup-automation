import assert from "node:assert/strict";
import { forecast, planDispatch, recommendDispatch, salesRate, vehicles } from "../lib/procurement/china-plan.ts";

const today = "2026-12-09";
const base = {
  id: "p", enot: "A00001", article: "ABC", name: "Товар",
  stock: 0, cartonUnits: 10, cartonM3: 1, weeks: [70, 70, 70, 70], arrivals: [],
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
console.log("PASS Закуп Китая: медиана, дефицит, пороги, коробность и последовательные отправки");
