"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Button from "../ui/Button";
import ChinaPlanDisclosure from "./ChinaPlanDisclosure";
import { ChoiceField } from "../ui/WorkspaceDateFields";
import Link from "next/link";
import { createChinaTransportDraft } from "../actions";
import { dateAt, evaluateDispatch, projectDispatchLine, reviewDays, vehicles, type Dispatch, type PlanLine } from "@/lib/procurement/china-plan";

const volume = (value: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
const number = (value: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
const dateLabel = (today: string, day: number) => dateAt(today, day).split("-").reverse().join(".");

export default function ChinaTransportPlanClient({ today, runId, plans, calculation, snapshots }: {
  calculation: ReactNode;
  snapshots: ReactNode;
  today: string;
  runId: string | null;
  plans: { best: Dispatch | null; current: Dispatch[]; future: Dispatch[]; split: Dispatch | null };
}) {
  const router = useRouter();
  const [picked, setPicked] = useState(plans.best?.vehicle.id ?? vehicles[0].id);
  const [only, setOnly] = useState("open");
  const [query, setQuery] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string>();
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const selected = plans.current.find(plan => plan.vehicle.id === picked);
  const capacity = selected?.vehicle.capacity ?? vehicles.find(vehicle => vehicle.id === picked)!.capacity;
  const getCartons = (line: PlanLine) => quantities[picked + ":" + line.product.id] ?? line.cartons;
  const updatedLoss = useMemo(() => selected && evaluateDispatch(today, selected.lines.map(line => ({
    ...line, cartons: quantities[picked + ":" + line.product.id] ?? line.cartons,
  })), selected.arrivalDay), [today, selected, picked, quantities]);
  const selectedLines = selected?.lines.filter(line => getCartons(line) > 0) ?? [];
  const selectedVolume = selectedLines.reduce((sum, line) => sum + getCartons(line) * line.product.cartonM3, 0);
  const outsideLines = selected?.lines.filter(line => line.dueDay !== null &&
    line.dueDay <= reviewDays && line.need > getCartons(line) * line.product.cartonUnits).length ?? 0;
  const missingPackaging = selected?.lines.filter(({ product, need, dueDay }) => need > 0 &&
    dueDay !== null && dueDay <= reviewDays && (!product.cartonUnits || !product.cartonM3)).length ?? 0;
  const selectedCartons = selectedLines.reduce((sum, line) => sum + getCartons(line), 0);
  const volumeMissing = Math.max(0, capacity - 10 - selectedVolume);
  const queryText = query.trim().toLocaleLowerCase("ru");
  const visible = selected?.lines.filter(line => {
    if (!line.need && !line.firstGap) return false;
    if (queryText && ![line.product.enot, line.product.article, line.product.name]
      .some(value => value.toLocaleLowerCase("ru").includes(queryText))) return false;
    const due = line.dueDay;
    switch (only) {
      case "open": return due !== null && due <= reviewDays;
      case "late": return due !== null && due < 0;
      case "today": return due === 0;
      case "soon": return due !== null && due > 0 && due <= reviewDays;
      case "included": return getCartons(line) > 0;
      case "outside": return line.need > getCartons(line) * line.product.cartonUnits && due !== null && due <= reviewDays;
      default: return true;
    }
  }).sort((a, b) => (a.dueDay ?? Infinity) - (b.dueDay ?? Infinity) ||
    a.product.enot.localeCompare(b.product.enot)) ?? [];

  const bestTruck = plans.current.find(plan => plan.vehicle.id !== "container" && plan.volume >= plan.vehicle.capacity - 10);
  const truckBenefit = plans.best?.vehicle.id === "container" && bestTruck ? plans.best.loss - bestTruck.loss : 0;

  function openDraft() {
    const id = requestId ?? crypto.randomUUID();
    setRequestId(id);
    setError("");
    startTransition(async () => {
      const result = await createChinaTransportDraft({
        runId, vehicleId: picked, requestId: id,
        items: selectedLines.map(line => ({ calculationItemId: line.product.id, cartons: getCartons(line) })),
      });
      if (result.orderId) router.push("/orders/" + result.orderId + "?from=zakup");
      else setError(result.error ?? "Не удалось открыть заказ");
    });
  }

  const container = plans.current.find(plan => plan.vehicle.id === "container");
  const truck = picked !== "container" ? selected : bestTruck ?? plans.current.find(plan => plan.vehicle.id !== "container");
  const loadLabel = (plan: Dispatch | undefined) => plan
    ? volume(plan.vehicle.id === picked ? selectedVolume : plan.volume) + " / " + plan.vehicle.capacity + " м³" : "—";

  return <>
    <div className="china-plan-actions">
      {calculation}
      <Button type="button" onClick={openDraft} disabled={pending}>
        {pending ? "Открываем черновик…" : "Оформить заказ"}
      </Button>
    </div>
    {error && <p role="alert" className="china-plan-notice">{error}</p>}
    <section className="china-plan-panel china-plan-transport">
      <div className="china-plan-summary">
        <div><span>Рекомендация</span>
          <strong>{plans.best?.vehicle.label ?? "Транспорт пока не набран"}</strong>
          {plans.best && <small>Прибытие {dateLabel(today, plans.best.arrivalDay)}</small>}
          {!plans.best && plans.future[0] && <small>Добор {dateLabel(today, plans.future[0].orderDay)}</small>}
        </div>
        <div><span>Контейнер</span><strong>{loadLabel(container)}</strong></div>
        <div><span>Фура</span><strong>{loadLabel(truck)}</strong>
          {truckBenefit > 0.1 && <small>Снижает риск дефицита на {number(truckBenefit)} шт.</small>}
        </div>
        <div><span>Вне отправки</span><strong>{outsideLines} позиций</strong>
          <small>{selectedCartons} кор. · {selectedLines.length} ЕНОТ в отправке</small>
        </div>
      </div>
      <div className="china-plan-vehicle">
        <span>Транспорт для заказа</span>
        <div className="china-plan-vehicle-choice">
          <ChoiceField variant="field" label="Транспорт для заказа" value={picked} disabled={pending}
            options={vehicles.map(vehicle => ({ value: vehicle.id, label: vehicle.label }))}
            onChange={id => {
              const value = vehicles.find(vehicle => vehicle.id === id);
              if (value) setPicked(value.id);
            }} />
        </div>
      </div>
      <p className="china-plan-load"><strong>{volume(selectedVolume)} / {capacity} м³</strong> · {selectedCartons} кор. · {selectedLines.length} ЕНОТ · вне отправки {outsideLines}</p>
      <progress aria-label="Загрузка выбранного транспорта" value={Math.min(selectedVolume, capacity)} max={capacity} />
      <p>{selectedVolume > capacity ? "Превышение " + volume(selectedVolume - capacity) + " м³" :
        "Свободно " + volume(capacity - selectedVolume) + " м³"}
        {volumeMissing > 0 ? " · до минимума " + volume(volumeMissing) + " м³" :
          selectedVolume > capacity ? "" : selectedVolume >= capacity - 1.5 ? " · целевая загрузка" : " · до цели " + volume(capacity - 1.5 - selectedVolume) + " м³"}</p>
      {selected && <p>Под риском около {number(updatedLoss ?? 0)} шт. · укладка по габаритам не проверена</p>}
      {missingPackaging > 0 && <p className="china-plan-notice">
        Без данных короба: {missingPackaging} ЕНОТ. Эти товары не входят в расчёт загрузки.{" "}
        <Link href="/logistics-import">Открыть «Габариты»</Link>
      </p>}
      <div className="china-plan-disclosures">
      {snapshots}
      <ChinaPlanDisclosure label="Сравнить варианты">
        <div className="china-plan-scroll">
          <table className="china-plan-table china-plan-comparison" aria-label="Сравнение вариантов доставки">
            <thead><tr><th>Отправка</th><th>Передать в ВЭД</th><th>Приход</th><th>Загрузка</th><th>Продажи под риском, шт.</th></tr></thead>
            <tbody>{[...plans.current, ...plans.future, ...plans.split ? [plans.split] : []].map((plan, index) =>
              <tr key={plan.vehicle.id + "-" + index}>
                <td>{plan === plans.split ? "Вторая отправка · " : ""}{plan.vehicle.label}</td>
                <td>{dateLabel(today, plan.orderDay)}</td>
                <td>{dateLabel(today, plan.arrivalDay)}</td>
                <td>{volume(plan.volume)} м³
                  {plan.volume < plan.vehicle.capacity - 10 && (" · не хватает " + volume(plan.vehicle.capacity - 10 - plan.volume) + " м³")}</td>
                <td>{number(Math.max(0, plan.loss))}</td>
              </tr>)}</tbody>
          </table>
        </div>
        {selected?.searchLimited && <p>Подбор предварительный. Показан лучший из проверенных составов.</p>}
      </ChinaPlanDisclosure>
      </div>
    </section>
    <section className="china-plan-panel china-plan-demand-panel">
      <div className="china-plan-heading">
        <h2>Потребность в закупке</h2>
        <div className="china-plan-filters">
          <input className="input workspace-search-field" type="search" aria-label="Поиск по ЕНОТу, артикулу или названию"
            value={query} onChange={event => setQuery(event.target.value)} />
          <div className="china-plan-filter-choice">
            <ChoiceField variant="field" label="Фильтр потребности" value={only} onChange={setOnly}
              options={[
                {value:"open",label:"Закуп и ближайшие 14 дней"},
                {value:"late",label:"Срок прошёл"},
                {value:"today",label:"Пора заказывать"},
                {value:"soon",label:"Скоро к заказу"},
                {value:"included",label:"В отправке"},
                {value:"outside",label:"Вне отправки"},
                {value:"all",label:"Вся потребность"},
              ]}/>
          </div>
        </div>
      </div>
      {visible.length === 0 ? <p>Нет позиций по выбранному фильтру</p> :
        <div className="china-plan-scroll china-plan-demand-scroll" tabIndex={0} role="region" aria-label="Таблица потребности в закупке">
        <table className="china-plan-table china-plan-demand" aria-label="Потребность в закупке">
          <colgroup><col />{Array.from({ length: 7 }, (_, index) => <col key={index} />)}</colgroup>
          <thead><tr><th>Товар / ЕНОТ</th><th>Темп, шт./день</th><th>На складах / ВЭД</th>
            <th>Заказать до</th><th>Первый дефицит</th><th>Потребность, шт.</th><th>В отправку, кор.</th><th>Объём, м³</th></tr></thead>
          {visible.map(line => {
            const { product, firstGap, dueDay } = line;
            const key = picked + ":" + product.id;
            const canEdit = product.cartonM3 > 0 && product.cartonUnits > 0 && line.need > 0;
            const cartons = getCartons(line);
            const missingCarton = product.cartonUnits <= 0
              ? (product.cartonM3 > 0 ? "Нет вложимости" : "Нет вложимости и объёма")
              : "Нет объёма короба";
            return <tbody key={key}>
              <tr aria-selected={expanded === key}>
                <td><button className="china-plan-item" type="button" aria-expanded={expanded === key}
                  onClick={() => setExpanded(expanded === key ? null : key)}><span aria-hidden="true">{expanded === key ? "▾" : "▸"}</span>{product.name}</button>
                  <small>{product.enot} · {product.article}</small></td>
                <td>{number(line.rate)} {line.adjustment ? (line.adjustment > 0 ? "↑ +10%" : "↓ −10%") : ""}
                  {Math.abs(line.recentRate - line.rate) >= Math.max(3 / 7, line.rate * 0.3) &&
                    <small>{line.recentRate > line.rate ? "Рост продаж" : "Снижение продаж"} · {number(line.recentRate)}</small>}</td>
                <td>{number(product.stock)} / {number(product.arrivals.reduce((sum, entry) => sum + entry.units, 0))}</td>
                <td>{dueDay === null ? "—" : dateLabel(today, dueDay)}
                  {dueDay !== null && dueDay <= reviewDays &&
                    <small>{dueDay < 0 ? "Срок прошёл" : dueDay === 0 ? "Пора заказывать" : "Скоро к заказу"}</small>}</td>
                <td>{firstGap ? dateLabel(today, firstGap.start) + " · " + (firstGap.end - firstGap.start + 1) + " дн." : "—"}</td>
                <td>{number(line.need)}</td>
                <td>{canEdit ? <input className="input" aria-label={"Короба " + product.article} type="number" step={1} min={0}
                  max={Math.ceil(line.need / product.cartonUnits)} value={cartons}
                  onChange={event => {
                    const value = Number(event.target.value);
                    if (Number.isInteger(value) && value >= 0 && value <= Math.ceil(line.need / product.cartonUnits))
                      setQuantities(current => ({ ...current, [key]: value }));
                  }} /> : (line.need
                    ? <Link className="china-plan-carton-link" href="/logistics-import"
                        aria-label={missingCarton + " для " + product.article + ". Открыть габариты"}>{missingCarton}</Link>
                    : "—")}</td>
                <td>{canEdit ? volume(cartons * product.cartonM3) : "—"}</td>
              </tr>
              {expanded === key && selected && <tr className="china-plan-detail-row"><td colSpan={8}><div className="china-plan-detail">
                <StockProjection today={today} plan={selected} line={{ ...line, cartons }} />
                <p>Продажи за 4 недели: {product.weeks.join(" / ")} шт. · в коробе {product.cartonUnits || "—"} шт.</p>
                {firstGap && <p>Под риском около {number(firstGap.units)} шт. до {dateLabel(today, firstGap.end)} включительно.</p>}
                {product.arrivals.length > 0 && <ul>{product.arrivals.map((entry, index) =>
                  <li key={index}>{entry.orderId ? <Link className="china-plan-arrival-link" href={"/orders/" + entry.orderId}>{entry.day ?? "Дата не определена"}</Link> : (entry.day ?? "Дата не определена")} · {number(entry.units)} шт.</li>)}</ul>}
              </div></td></tr>}
            </tbody>;
          })}
        </table>
      </div>}
    </section>
  </>;
}

function StockProjection({ today, plan, line }: { today: string; plan: Dispatch; line: PlanLine }) {
  const projection = projectDispatchLine(today, line, plan.arrivalDay);
  const step = 7;
  const points = projection.startStocks.filter((_, day) => day % step === 0);
  const maximum = Math.max(1, ...points);
  const width = 720;
  const height = 152;
  const chartTop = 12;
  const chartBottom = 122;
  const left = 64;
  const right = 18;
  const xy = points.map((units, index) => ({
    x: left + (width - left - right) * index / Math.max(1, points.length - 1),
    y: chartBottom - (chartBottom - chartTop) * units / maximum,
  }));
  const trace = xy.map(({ x, y }) => x + "," + y).join(" ");
  const ticks = [...new Set([0, ...points.flatMap((_, i) => i > 0 && i < points.length - 3 && i % 6 === 0 ? [i] : []), points.length - 1])];
  return <figure className="china-plan-projection">
    <figcaption><strong>Прогноз запаса по неделям</strong>
      <span>{line.cartons > 0 ? "Расчётный приход " + dateLabel(today, plan.arrivalDay) : "Без новой партии"}</span>
    </figcaption>
    <div className="china-plan-chart-scroll">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Линейный прогноз запаса в штуках">
        {[0, 0.5, 1].map(fraction => {
          const y = chartBottom - (chartBottom - chartTop) * fraction;
          return <g key={fraction}><line className="china-plan-gridline" x1={left} x2={width - right} y1={y} y2={y} />
            <text x={left - 8} y={y + 4} textAnchor="end">{number(maximum * fraction)}</text></g>;
        })}
        <polygon className="china-plan-chart-fill" points={`${left},${chartBottom} ${trace} ${xy.at(-1)?.x ?? left},${chartBottom}`} />
        <polyline className="china-plan-chart-line" points={trace} />
        {xy.map(({ x, y }, i) => <circle key={i} cx={x} cy={y} r={2.6}>
          <title>{dateLabel(today, i * step)} · {number(points[i])} шт.</title>
        </circle>)}
        {ticks.map(i => <text key={i} textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}
          x={xy[i].x} y={height - 7}>{dateLabel(today, i * step).slice(0, 5)}</text>)}
      </svg>
    </div>
    <p>{projection.firstGap
      ? "Первый дефицит " + dateLabel(today, projection.firstGap.start) + " · всего под риском " + number(projection.loss) + " шт."
      : "В пределах прогноза дефицита нет."}</p>
  </figure>;
}
