"use client";

import {useRouter} from "next/navigation";
import {useConfirmAction} from "../ui/ConfirmAction";
import { level } from "@/lib/workspace/policy";
import { useWork } from "../WorkAccess";
import { displayNumber, exactNumber, exactSurplus } from "@/lib/number-display";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import Button from "../ui/Button";
import ProductDetailsDialog from "../ui/ProductDetailsDialog";
import { ChoiceField } from "../ui/WorkspaceDateFields";
import Link from "next/link";
import { useChinaDraft } from "./useChinaDraft";
import { februaryEstimate, isFebruaryImport } from "@/lib/procurement/ved-arrival";
import { track } from "@/lib/usage/client";
import { cargoWeight, payloadLimit, cargoWarning, dateAt, evaluateDispatch, projectDispatchLine, reviewDays, vehicles, type Dispatch, type PlanLine } from "@/lib/procurement/china-plan";

const volume = (value: number) => displayNumber(value, "shipmentVolume", "", { card: true });
const number = (value: number) => displayNumber(value, "count");
const dateLabel = (today: string, day: number) => dateAt(today, day).split("-").reverse().join(".");

export default function ChinaTransportPlanClient({ today, runId, plans, calculation, notes=[] }: {
  notes?: string[]; calculation: ReactNode;
  today: string;
  runId: string | null;
  plans: { best: Dispatch | null; current: Dispatch[]; future: Dispatch[]; split: Dispatch | null };
}) {
  const ask=useConfirmAction();
  const scope=useWork(),router=useRouter();
  const canOrder=scope.role==="analyst"&&level(scope,"purchase")===3;
  useEffect(()=>{const tick=()=>{if(!document.hidden)router.refresh()};const timer=setInterval(tick,90000);window.addEventListener("focus",tick);return ()=>{clearInterval(timer);window.removeEventListener("focus",tick)}},[router]);
  const [picked, setPicked] = useState(plans.best?.vehicle.id ?? vehicles[0].id);
  const [only, setOnly] = useState("open");
  const [query, setQuery] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const { openDraft, pending, error } = useChinaDraft();
  const selected = plans.current.find(plan => plan.vehicle.id === picked);
  const capacity = selected?.vehicle.capacity ?? vehicles.find(vehicle => vehicle.id === picked)!.capacity;
  const getCartons = (line: PlanLine) => quantities[picked + ":" + line.product.id] ?? line.cartons;
  const updatedLoss = useMemo(() => selected && evaluateDispatch(today, selected.lines.map(line => ({
    ...line, cartons: quantities[picked + ":" + line.product.id] ?? line.cartons,
  })), selected.arrivalDay), [today, selected, picked, quantities]);
  const selectedLines = selected?.lines.filter(line => getCartons(line) > 0) ?? [];
  const selectedVolume = selectedLines.reduce((sum, line) => sum + getCartons(line) * line.product.cartonM3, 0);
  const limit = payloadLimit(picked);
  const weight = cargoWeight(selectedLines.map(line => ({ cartons: getCartons(line), kg: line.product.cartonKg })),limit);
  const blocked = !selected || !selectedLines.length || weight.missing > 0 || weight.overweight || selectedVolume > capacity + 1e-8;
  const outsideLines = selected?.lines.filter(line => line.dueDay !== null &&
    line.dueDay <= reviewDays && line.need > getCartons(line) * line.product.cartonUnits).length ?? 0;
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

  useEffect(() => {
    const code=new URLSearchParams(location.search).get("taskProduct");
    if(!code?.startsWith("plan:")) return;
    const [,vehicle,id]=code.split(":");
    const match=plans.current.find(plan=>plan.vehicle.id===vehicle&&plan.lines.some(line=>line.product.id===id));
    if(match){setPicked(match.vehicle.id);setSelectedProductId(id)}
  }, [plans.current]);
  const detail = selected?.lines.find(line => line.product.id === selectedProductId);

  return <>
    <div className="china-plan-actions">
      {calculation}
      {canOrder&&<Button type="button" data-usage="proc.draft" disabled={!canOrder || pending || blocked || (!runId&&selectedLines.length>0)} onClick={async() => {if(!notes.length||await ask("Проверить источники",notes.join("\n")+"\nСформировать заказ по доступным данным?"))openDraft({
        runId, vehicleId: picked,
        items: selectedLines.map(line => ({ calculationItemId: line.product.id, cartons: getCartons(line) })),
      })}}>
        {pending ? "Открываем черновик…" : "Сформировать заказ по расчёту"}
      </Button>}
    </div>
    {error && <p role="alert" className="china-plan-notice">{error}</p>}
    <section className="china-plan-panel china-plan-transport">
      <div className="china-plan-summary">
        <div><span>Рекомендация</span>
          <strong>{plans.best?.vehicle.label ?? "Транспорт пока не набран"}</strong>
          {plans.best && <small>Прибытие {dateLabel(today, plans.best.arrivalDay)}</small>}
          {!plans.best && plans.future[0] && <small>Добор {dateLabel(today, plans.future[0].orderDay)}</small>}
        </div>
        <div className="china-plan-fill">
          <span>Заполняемость</span>
          <strong>{selected ? volume(selectedVolume) + " / " + capacity + " м³" : "—"}</strong>
            <div className="china-plan-vehicle-choice">
              {vehicles.map(vehicle => <span key={vehicle.id} aria-hidden="true">{vehicle.label}</span>)}
              <ChoiceField variant="field" label="Транспорт для заказа" value={picked} disabled={pending}
                options={vehicles.map(vehicle => ({ value: vehicle.id, label: vehicle.label }))}
                onChange={id => {
                  const vehicle = vehicles.find(option => option.id === id);
                  if (vehicle && vehicle.id !== picked) {
                    setPicked(vehicle.id);
                    if (plans.current.some(plan => plan.vehicle.id === vehicle.id)) track("proc.transport",vehicle.id);
                  }
                }} />
            </div>
          {selected && <>
            <progress aria-label="Загрузка выбранного транспорта" value={Math.min(selectedVolume, capacity)} max={capacity} />
            <small className="china-plan-load">Вес {displayNumber(weight.kg, "weight", "", { card: true })} / {number(limit)} кг</small>
            <small className="china-plan-load">{selectedCartons} кор. · {selectedLines.length} ЕНОТ · вне отправки {outsideLines} ЕНОТ</small>
          </>}
        </div>
        <div>
          <span>{selectedVolume > capacity ? "Превышение" : "Свободно"}</span>
          <strong>{selected ? (selectedVolume > capacity ? exactSurplus(selectedVolume, capacity) : volume(capacity - selectedVolume)) + " м³" : "—"}</strong>
          <small>{!selected ? "Нет расчёта" : selectedVolume > capacity ? "Превышена вместимость" :
            volumeMissing > 0 ? "До минимума: " + volume(volumeMissing) + " м³" :
            selectedVolume >= capacity - 1.5 ? "Целевая загрузка · до минимума 0 м³" : "Минимум достигнут · до минимума 0 м³"}</small>
        </div>
        <div>
          <span>Под риском</span>
          <strong>{updatedLoss != null ? "≈ " + number(updatedLoss) + " шт." : "—"}</strong>
          {!selected && <small>Нет расчёта</small>}
        </div>
      </div>
      {cargoWarning(weight.kg,limit) && <p role={weight.overweight?"alert":"status"} className="china-plan-notice">{cargoWarning(weight.kg,limit)}</p>}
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
      {!selected ? <p>Ожидаем исходные данные для первого расчёта.</p> :
        visible.length === 0 ? <p>Нет позиций по выбранному фильтру</p> :
        <div className="china-plan-scroll china-plan-demand-scroll" tabIndex={0} role="region" aria-label="Таблица потребности в закупке">
        <table className="china-plan-table china-plan-demand" aria-label="Потребность в закупке">
          <colgroup><col />{Array.from({ length: 7 }, (_, index) => <col key={index} />)}</colgroup>
          <thead><tr><th>Товар / ЕНОТ</th><th>Темп, шт./день</th><th>На складах / ВЭД</th>
            <th>Заказать до</th><th>Первый дефицит</th><th>Потребность, шт.</th><th>В отправку, кор.</th><th>Объём, м³</th></tr></thead>
          <tbody>{visible.map(line => {
            const { product, firstGap, dueDay } = line;
            const key = picked + ":" + product.id;
            const complete = product.cartonM3 > 0 && product.cartonUnits > 0 && product.cartonKg > 0 && line.need > 0;
            const canEdit=canOrder&&complete;
            const cartons = getCartons(line);
            const recentChange = line.recentRate - line.rate;
            const showRecentChange = line.rate > 0 && Math.abs(recentChange) >= Math.max(3 / 7, line.rate * 0.3);
            const change = line.adjustment || (showRecentChange ? recentChange / line.rate : 0);
            const missingCarton = product.cartonUnits <= 0
              ? (product.cartonM3 > 0 ? "Нет вложимости" : "Нет вложимости и объёма")
              : product.cartonM3 <= 0 ? "Нет объёма короба" : "Нет веса короба";
            return <tr key={key}>
                <td><button className="china-plan-item" type="button" aria-haspopup="dialog"
                  data-usage="proc.transport" onClick={() => { setSelectedProductId(product.id); track("proc.transport","details"); }}>{product.name}</button>
                  <small>{product.enot} · {product.article}</small></td>
                <td title={exactNumber(line.rate)}>{displayNumber(line.rate, "dailySales")}
                  {change !== 0 && <small className="china-plan-rate-change" data-direction={change > 0 ? "up" : "down"}
                    aria-description={line.adjustment ? "Корректировка расчётного темпа" : "Темп последней полной недели к расчётному темпу"}>
                    <span aria-hidden="true">{change > 0 ? "↑" : "↓"} </span>
                    {displayNumber(change,"change","%",{ratio:true,signed:true})}
                  </small>}
                </td>
                <td>{notes.length>0&&<small title={notes.join(" · ")}>ⓘ По доступным данным</small>}{number(product.stock)} / {number(product.arrivals.reduce((sum, entry) => sum + entry.units, 0))}
                  {product.arrivals.map((entry, index) => <small key={index}>
                    {number(entry.units)} шт.{entry.orderId && <> (<Link className="china-plan-arrival-link" href={"/ved/orders/" + entry.orderId}>{entry.orderNumber?.trim() || "Заказ"}</Link>)</>}
                    {entry.kind==="supplier"?" · У поставщика":entry.kind==="bridge"?" · Ожидается обновление 1С":null}
                    {entry.day && <> · {entry.imported && isFebruaryImport(entry.orderNumber, entry.day)
                      ? februaryEstimate : entry.day.slice(0, 10).split("-").reverse().join(".")}</>}
                  </small>)}
                </td>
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
                  }} /> : complete?number(cartons):(line.need
                    ? <Link className="china-plan-carton-link"
                        href={"/zakup/reference?edit=" + encodeURIComponent(product.enot)}
                        aria-label={missingCarton + " для " + product.article + ". Открыть карточку упаковки"}>{missingCarton}</Link>
                    : "—")}</td>
                <td title={complete ? exactNumber(cartons * product.cartonM3) : undefined}>{complete ? displayNumber(cartons * product.cartonM3, "shipmentVolume") : "—"}</td>
              </tr>;
          })}</tbody>
        </table>
      </div>}
    </section>
    {selected && detail && <ProductDetailsDialog title={detail.product.name}
      subtitle={detail.product.enot + " · " + detail.product.article} onClose={() => setSelectedProductId(null)}>
      <div className="china-plan-detail">
        <StockProjection today={today} plan={selected} line={{ ...detail, cartons: getCartons(detail) }} />
      </div>
    </ProductDetailsDialog>}
  </>;
}

function StockProjection({ today, plan, line }: { today: string; plan: Dispatch; line: PlanLine }) {
  const projection = projectDispatchLine(today, line, plan.arrivalDay);
  const step = 7;
  const lastDay = projection.startStocks.length - 1;
  const points = projection.startStocks.flatMap((units, day) => day % step === 0 || day === lastDay ? [{ units, day }] : []);
  const maximum = Math.max(1, ...points.map(point => point.units));
  const width = 720;
  const height = 152;
  const chartTop = 12;
  const chartBottom = 122;
  const left = 64;
  const right = 18;
  const xy = points.map(({units, day}) => ({
    x: left + (width - left - right) * day / Math.max(1, lastDay),
    y: chartBottom - (chartBottom - chartTop) * units / maximum,
  }));
  const trace = xy.map(({ x, y }) => x + "," + y).join(" ");
  const ticks = [...new Set([0, ...points.flatMap((_, i) => i > 0 && i < points.length - 3 && i % 6 === 0 ? [i] : []), points.length - 1])];
  return <figure className="china-plan-projection">
    <figcaption><strong>Прогноз остатков по неделям</strong>
      <span>{line.cartons > 0
        ? number(line.cartons * line.product.cartonUnits) + " шт. из новой партии · " + dateLabel(today, plan.arrivalDay)
        : "Новая партия в прогнозе не учтена"}</span>
    </figcaption>
    <p>По горизонтали — даты, по вертикали — остаток в штуках на начало дня. Запас уменьшается по расчётному темпу продаж и пополняется в даты поставок. Поставки без даты и просроченные поставки в расчёт не входят.</p>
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
          <title>{dateLabel(today, points[i].day)} · {number(points[i].units)} шт.</title>
        </circle>)}
        {ticks.map(i => <text key={i} textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}
          x={xy[i].x} y={height - 7}>{dateLabel(today, points[i].day).slice(0, 5)}</text>)}
      </svg>
    </div>
    <dl className="china-plan-forecast-summary">
      <div><dt>Остаток на складах</dt><dd>{number(line.product.stock)} шт.</dd></div>
      <div><dt>Расчётный темп продаж</dt><dd>{displayNumber(line.rate, "dailySales")} шт. в день</dd></div>
      <div><dt>Продажи за 4 недели, от старой к новой</dt><dd>{line.product.weeks.map(number).join(" / ")} шт.</dd></div>
      <div><dt>В транспортном коробе</dt><dd>{line.product.cartonUnits ? number(line.product.cartonUnits) + " шт." : "Нет данных"}</dd></div>
      <div><dt>Вес короба</dt><dd>{line.product.cartonKg > 0 ? displayNumber(line.product.cartonKg, "weight", "", { card: true }) + " кг" : "Нет данных"}</dd></div>
      <div><dt>Первый день нехватки</dt><dd>{projection.firstGap ? dateLabel(today, projection.firstGap.start) : "Нет в пределах прогноза"}</dd></div>
      <div><dt>Ожидаемая нехватка до {dateLabel(today, lastDay)}</dt><dd>{number(projection.loss)} шт.</dd></div>
    </dl>
  </figure>;
}
