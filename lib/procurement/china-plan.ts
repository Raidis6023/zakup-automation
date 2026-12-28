export const vehicles = [
  { id: "container", label: "Контейнер 68 м³", days: 90, capacity: 68 },
  { id: "truck_90", label: "Фура 90 м³", days: 80, capacity: 90 },
  { id: "truck_100", label: "Фура 100 м³", days: 80, capacity: 100 },
] as const;

export const reviewDays = 14;
export const payloadKg = 20_000;
// Carton weights can have four decimal places in the order editor.
const massScale = 10_000;
const maxMass = payloadKg * massScale;
export function payloadLimit(vehicle?:string|null){return vehicle==="container"?22_000:payloadKg}
export function cargoWarning(kg:number,limit:number){
 const fmt=(n:number)=>n.toLocaleString("ru-RU",{maximumFractionDigits:4});
 if(kg>limit)return "Превышен предел "+fmt(limit)+" кг на "+fmt(kg-limit)+" кг.";
 return kg>payloadKg?"Выше рекомендации на "+fmt(kg-payloadKg)+" кг. До предела осталось "+fmt(limit-kg)+" кг.":"";
}
function boxMass(kg: number) {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  const scaled = kg * massScale;
  return Math.max(1, Math.ceil(scaled - 1e-7));
}

export function cargoWeight(rows: { cartons: number; kg: number }[], limit=payloadKg) {
  let mass = 0, missing = 0;
  for (const { cartons, kg } of rows) {
    if (!cartons) continue;
    const perBox = boxMass(kg);
    if (!perBox || !Number.isSafeInteger(cartons) || cartons < 0) missing++;
    else mass += perBox * cartons;
  }
  return { kg: mass / massScale, missing, overweight: mass > limit * massScale };
}
const volumeScale = 1_000_000;
const evaluationDays = reviewDays + 2 * vehicles[0].days;
const dayMs = 86_400_000;

export type Vehicle = typeof vehicles[number];
export type Arrival = { kind?: "bridge" | "supplier" | "ordered"; day: string | null; units: number; orderId?: string; orderNumber?: string | null; imported?: boolean };
export type PlanProduct = {
  id: string;
  enot: string;
  article: string;
  name: string;
  stock: number;
  cartonUnits: number;
  cartonM3: number;
  cartonKg: number;
  seasonal?: boolean;
  weeks: number[];
  arrivals: Arrival[];
  /** A lower sales rate is only used when in-stock history supports it. */
  canReduceRate?: boolean;
};
export type Delivery = { day: number; units: number };
export type PlanLine = {
  product: PlanProduct;
  rate: number;
  recentRate: number;
  adjustment: number;
  dueDay: number | null;
  need: number;
  cartons: number;
  firstGap: { start: number; end: number; units: number } | null;
};
export type Dispatch = {
  vehicle: Vehicle;
  orderDay: number;
  arrivalDay: number;
  volume: number;
  lines: PlanLine[];
  loss: number;
  searchLimited: boolean;
};

export function dayOffset(today: string, day: string) {
  return Math.round((Date.parse(day) - Date.parse(today)) / dayMs);
}

export function dateAt(today: string, offset: number) {
  return new Date(Date.parse(today) + offset * dayMs).toISOString().slice(0, 10);
}

function median(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function salesRate(weeks: number[], canReduceRate = false) {
  const base = median(weeks) || weeks.reduce((a, b) => a + b, 0) / weeks.length;
  const previous = median(weeks.slice(0, 3));
  const recent = weeks[3];
  const recentPrevious = weeks[2];
  const direction = (value: number, ref: number) =>
    Math.abs(value - ref) >= 3 && Math.abs(value - ref) >= ref * 0.1
      ? Math.sign(value - ref) : 0;
  const currentTrend = direction(recent, previous);
  // Compare two complete, successive weeks against an earlier reference.
  const sustained = currentTrend !== 0 &&
    currentTrend === direction(recentPrevious, median(weeks.slice(0, 2)));
  const adjustment = sustained && (currentTrend > 0 || canReduceRate) ? currentTrend * 0.1 : 0;
  return { rate: base * (1 + adjustment) / 7, recentRate: recent / 7, adjustment };
}

export function forecast(stock: number, rate: number, arrivals: Delivery[], days: number) {
  const inbound = new Map<number, number>();
  for (const { day, units } of arrivals) {
    inbound.set(day, (inbound.get(day) ?? 0) + units);
  }
  let balance = Math.max(0, stock);
  let loss = 0;
  let firstGap: PlanLine["firstGap"] = null;
  const startStocks: number[] = [];
  for (let day = 0; day < days; day++) {
    balance += inbound.get(day) ?? 0;
    startStocks.push(balance);
    const shortage = Math.max(0, rate - balance);
    if (shortage > 1e-8) {
      loss += shortage;
      if (!firstGap) firstGap = { start: day, end: day, units: shortage };
      else if (firstGap.end === day - 1) {
        firstGap.end = day;
        firstGap.units += shortage;
      }
    }
    balance = Math.max(0, balance - rate);
  }
  return { loss, firstGap, startStocks };
}

function prepare(today: string, product: PlanProduct, additional?: Dispatch) {
  const trend = salesRate(product.weeks, product.canReduceRate);
  // Overdue orders stay visible in the order list but do not silently become stock today.
  const arrivals = product.arrivals.map(({ day, units, kind }) => ({ day: kind === "bridge" ? 0 : day === null ? -1 : dayOffset(today, day), units }))
    .filter(({ day }) => day >= 0);
  const extra = additional?.lines.find(({ product: line }) => line.id === product.id);
  if (extra?.cartons) arrivals.push({ day: additional!.arrivalDay, units: extra.cartons * product.cartonUnits });
  return { product, ...trend, arrivals, base: forecast(product.stock, trend.rate, arrivals, evaluationDays) };
}

function toPlanLine(input: ReturnType<typeof prepare>, vehicle: Vehicle, orderDay: number) {
  const { product, rate, recentRate, adjustment, arrivals, base } = input;
  const arrivalDay = orderDay + vehicle.days;
  const dueDay = base.firstGap === null ? null : base.firstGap.start - vehicle.days;
  let balance = base.startStocks[arrivalDay];
  let maxShortage = 0;
  for (let day = arrivalDay; day < arrivalDay + vehicle.days; day++) {
    if (day > arrivalDay) {
      for (const incoming of arrivals) if (incoming.day === day) balance += incoming.units;
    }
    balance -= rate;
    maxShortage = Math.max(maxShortage, -balance);
  }
  // Reserved goods can be dispatched later. They reduce new procurement, never physical stock.
  const reserved = product.arrivals.reduce((sum, item) => sum + (item.kind==="supplier" ? item.units : 0),0);
  const need = Math.ceil(Math.max(0, maxShortage - reserved - 1e-8));
  return { product, rate, recentRate, adjustment, dueDay, need, cartons: 0, firstGap: base.firstGap };
}

type Pack = { volume: number; mass: number; benefit: number; picks: Map<string, number> };

function pack(lines: PlanLine[], vehicle: Vehicle, orderDay: number, inputs: Map<string, ReturnType<typeof prepare>>) {
  const max = vehicle.capacity * volumeScale;
  const minimum = (vehicle.capacity - 10) * volumeScale;
  const options = lines.filter(({ product, need, dueDay }) =>
    product.cartonUnits > 0 && product.cartonM3 > 0 && boxMass(product.cartonKg) > 0 && need > 0 &&
    dueDay !== null && dueDay <= orderDay + reviewDays);
  const arrivalDay = orderDay + vehicle.days;
  const priority = (a: PlanLine, b: PlanLine) =>
    a.dueDay! - b.dueDay! || b.rate - a.rate || a.product.enot.localeCompare(b.product.enot);
  const ranked = [...options].sort(priority);
  const getVolume = (line: PlanLine) => Math.round(line.product.cartonM3 * volumeScale);
  const getLimit = (line: PlanLine) => Math.min(
    Math.ceil(line.need / line.product.cartonUnits), Math.floor(max / getVolume(line)),
    Math.floor(maxMass / boxMass(line.product.cartonKg)),
  );
  const benefit = (line: PlanLine, cartons: number) => {
    const { product, arrivals, base } = inputs.get(line.product.id)!;
    return base.loss - forecast(product.stock, line.rate,
      [...arrivals, { day: arrivalDay, units: cartons * product.cartonUnits }], evaluationDays).loss;
  };
  const makePack = (ordered: PlanLine[]) => {
    const picks = new Map<string, number>();
    let volume = 0;
    let mass = 0;
    let saved = 0;
    for (const line of ordered) {
      const perBox = getVolume(line);
      if (perBox <= 0) continue;
      const weight = boxMass(line.product.cartonKg);
      const count = Math.min(getLimit(line), Math.floor((max - volume) / perBox),
        Math.floor((maxMass - mass) / weight));
      if (!count) continue;
      picks.set(line.product.id, count);
      volume += perBox * count;
      mass += weight * count;
      saved += benefit(line, count);
    }
    return { volume, mass, benefit: saved, picks };
  };
  const importance = new Map(ranked.map(line => {
    const count = getLimit(line);
    return [line.product.id, count > 0 ? benefit(line, count) / (count * getVolume(line)) : 0];
  }));
  const candidates: Pack[] = [
    makePack(ranked),
    makePack([...ranked].sort((a, b) => a.product.cartonKg / a.product.cartonM3 -
      b.product.cartonKg / b.product.cartonM3 || priority(a, b))),
    makePack([...ranked].sort((a, b) =>
      importance.get(b.product.id)! - importance.get(a.product.id)! || priority(a, b))),
    makePack([...ranked].sort((a, b) => getVolume(b) - getVolume(a) || priority(a, b))),
    makePack([...ranked].sort((a, b) => getVolume(a) - getVolume(b) || priority(a, b))),
  ];
  const compare = (a: Pack, b: Pack) =>
    Number(b.volume >= minimum) - Number(a.volume >= minimum) ||
    (a.volume < minimum && b.volume < minimum ? b.volume - a.volume : b.benefit - a.benefit) ||
    b.volume - a.volume;

  // Keep alternatives of equal volume but different mass for later cartons.
  // A bounded search budget keeps a large catalog responsive. The tested
  // feasible compositions above remain available if the budget is exhausted.
  const budget = orderDay === 0 ? 28_000 : 3_000;
  let transitions = 0;
  let limited = false;
  let states = new Map<string, Pack>([["0:0", { volume: 0, mass: 0, benefit: 0, picks: new Map() }]]);
  for (const line of ranked) {
    const perBox = getVolume(line);
    if (perBox <= 0) continue;
    const limit = getLimit(line);
    if (states.size * limit + transitions > budget) { limited = true; break; }
    transitions += states.size * limit;
    const next = new Map(states);
    for (let count = 1; count <= limit; count++) {
      const improved = benefit(line, count);
      const volume = perBox * count;
      for (const state of states.values()) {
        const totalVolume = state.volume + volume;
        const mass = state.mass + count * boxMass(line.product.cartonKg);
        if (totalVolume > max || mass > maxMass) continue;
        const saved = state.benefit + improved;
        const key = totalVolume + ":" + mass;
        const old = next.get(key);
        if (!old || saved > old.benefit + 1e-8) {
          const picks = new Map(state.picks);
          picks.set(line.product.id, count);
          next.set(key, { volume: totalVolume, mass, benefit: saved, picks });
        }
      }
    }
    states = next;
  }
  let best = candidates.sort(compare)[0];
  for (const state of states.values()) {
    if (compare(state, best) < 0) best = state;
  }
  return { ...best, limited };
}

export function planDispatch(today: string, products: PlanProduct[], vehicle: Vehicle, orderDay = 0, previous?: Dispatch): Dispatch {
  const input = products.filter(product => !product.seasonal).map(product => prepare(today, product, previous));
  const byId = new Map(input.map(i => [i.product.id, i]));
  const lines = input.map(item => toPlanLine(item, vehicle, orderDay));
  const selection = pack(lines, vehicle, orderDay, byId);
  return {
    vehicle, orderDay, arrivalDay: orderDay + vehicle.days, volume: selection.volume / volumeScale,
    lines: lines.map(line => ({ ...line, cartons: selection.picks.get(line.product.id) ?? 0 })),
    loss: input.reduce((sum, item) => sum + item.base.loss, 0) - selection.benefit,
    searchLimited: selection.limited,
  };
}

export function recommendDispatch(today: string, products: PlanProduct[]) {
  const current = vehicles.map(vehicle => planDispatch(today, products, vehicle));
  const viable = current.filter(plan => plan.volume >= plan.vehicle.capacity - 10);
  const best = viable.find(plan => plan.vehicle.id === "container") ?? viable.at(0) ?? null;
  const future = [];
  for (const now of current) {
    const { vehicle } = now;
    if (now.volume >= vehicle.capacity - 1.5) continue;
    for (let offset = 1; offset <= reviewDays; offset++) {
      const plan = planDispatch(today, products, vehicle, offset);
      if (plan.volume < vehicle.capacity - 10) continue;
      const needsMoreVolume = now.volume < vehicle.capacity - 10;
      const closesLoadingGap = plan.volume >= vehicle.capacity - 1.5 && plan.loss <= now.loss + 1e-8;
      if (needsMoreVolume || closesLoadingGap) { future.push(plan); break; }
    }
  }
  const split = best ? vehicles.map(vehicle => planDispatch(today, products, vehicle, 0, best))
    .filter(plan => plan.volume >= plan.vehicle.capacity - 10 && plan.loss + 1e-8 < best.loss)
    .sort((a, b) => a.loss - b.loss || a.vehicle.capacity - b.vehicle.capacity).at(0) ?? null : null;
  return { best, current, future: future.sort((a, b) => a.orderDay - b.orderDay), split };
}

export function projectDispatchLine(today: string, line: PlanLine, arrivalDay: number) {
  const { product, rate, cartons } = line;
  const input = prepare(today, product);
  return forecast(product.stock, rate,
    [...input.arrivals, { day: arrivalDay, units: cartons * product.cartonUnits }], evaluationDays);
}

export function evaluateDispatch(today: string, lines: PlanLine[], arrivalDay: number) {
  return lines.reduce((loss, line) => loss + projectDispatchLine(today, line, arrivalDay).loss, 0);
}
