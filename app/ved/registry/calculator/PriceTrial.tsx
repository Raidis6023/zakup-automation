"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Button from "@/app/ui/Button";
import { useConfirmAction } from "@/app/ui/ConfirmAction";
import { calculateVed } from "@/lib/ved-calculation/engine";
import { trialAction, type Source, type readTrial } from "./trials";
import styles from "./trial.module.css";
type Data = NonNullable<Awaited<ReturnType<typeof readTrial>>>;
const fmt = (x: number) => x.toLocaleString("ru", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
export default function PriceTrial({ data: { base, rows }, source }: { data: Data; source: Source }) {
  const input = base.input_data,
    p = input.product,
    router = useRouter(),
    ask = useConfirmAction();
  const [raw, set] = useState(String(p.unitPriceCny)),
    [name, title] = useState("Вариант " + (rows.length + 1)),
    [error, report] = useState(""),
    [pending, start] = useTransition();
  const price = Number(raw.replace(",", "."));
  function values(n: number) {
    try {
      const v = calculateVed({ ...input, product: { ...p, unitPriceCny: n } });
      return [
        n,
        v.scenarios["40hq"].managementCostPerUnitRub,
        v.scenarios.moq.managementCostPerUnitRub,
        v.averageCostPerUnitRub,
      ];
    } catch {
      return null;
    }
  }
  const orig = values(p.unitPriceCny),
    test = price > 0 ? values(price) : null;
  function act(mode: Parameters<typeof trialAction>[1], id?: string, label = name) {
    report("");
    start(async () => {
      try {
        const file = await trialAction(source, mode, label, id ? p.unitPriceCny : price, id);
        if (file) {
          const link = document.createElement("a");
          link.href = "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + file;
          link.download = "Тестовый расчёт " + base.article + ".xlsx";
          link.click();
        } else {
          if (mode === "save") title("Вариант " + (rows.length + 2));
          router.refresh();
        }
      } catch {
        report("Не удалось выполнить действие. Проверьте данные и повторите попытку.");
      }
    });
  }
  return (
    <article className={"ved-module-panel " + styles.trial}>
      <h2>
        {base.article} · {base.title}
      </h2>
      <details>
        <summary>
          Исходные параметры · версия {base.version_no} от {base.calculation_date}
        </summary>
        <p>
          Курс ¥ {fmt(input.currency.cnyRub)} ₽ · € {fmt(input.currency.eurRub)} ₽ · MOQ {p.moqUnits} шт. ·{" "}
          {p.unitsPerCarton} шт. в коробе · {p.cartonGrossKg} кг · {p.cartonVolumeM3} м³
        </p>
        <p>
          Контейнер {input.container.usableVolumeM3} м³ · перевозка до границы{" "}
          {fmt(input.expenses.freightBeforeBorderRub)} ₽ · после границы{" "}
          {fmt(input.expenses.freightAfterBorderRub)} ₽ · НДС {input.customs.vatPercent}% · пошлина{" "}
          {input.customs.adValoremPercent}% / {input.customs.specificEurPerUnit} €
        </p>
      </details>
      <div>
        <label>
          Цена, ¥ <input className="input" value={raw} inputMode="decimal" onChange={(e) => set(e.target.value)} />
        </label>
        <Button variant="secondary" onClick={() => set(String(p.unitPriceCny))}>
          Вернуть исходную цену
        </Button>
      </div>
      {orig && test ? (
        <table>
          <thead>
            <tr>
              {["Показатель", "Исходный", "Тестовый", "Изменение"].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {["Цена, ¥", "40HQ, ₽/шт.", "MOQ, ₽/шт.", "Средняя, ₽/шт."].map((label, i) => (
              <tr key={label}>
                <td>{label}</td>
                <td>{fmt(orig[i])}</td>
                <td>{fmt(test[i])}</td>
                <td>
                  {fmt(test[i] - orig[i])} {orig[i] > 0 && "(" + fmt((test[i] / orig[i] - 1) * 100) + "%)"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>Проверьте цену и исходные данные</p>
      )}
      <div>
        <input
          className="input"
          aria-label="Название сценария"
          value={name}
          maxLength={80}
          onChange={(e) => title(e.target.value)}
        />
        <Button disabled={pending || !test || !name.trim()} onClick={() => act("save")}>
          Сохранить мой расчёт
        </Button>
        <Button variant="secondary" disabled={pending || !test} onClick={() => act("export")}>
          Скачать Excel
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {rows.map((r) => (
        <div key={r.id}>
          <strong>
            {r.name} · {fmt(r.price)} ¥
          </strong>
          {r.version_id !== base.id
            ? "Исходная версия отличается"
            : values(r.price)
              ? fmt(values(r.price)![3]) + " ₽/шт."
              : "Проверьте параметры"}
          <Button
            variant="secondary"
            onClick={() => {
              set(String(r.price));
              title((r.name + " · копия").slice(0, 80));
            }}
          >
            {r.version_id !== base.id ? "Пересчитать на этой версии" : "Открыть"}
          </Button>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => {
              const n = window.prompt("Название сценария", r.name)?.trim();
              if (n && n.length <= 80) act("rename", r.id, n);
            }}
          >
            Переименовать
          </Button>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={async () => {
              if (await ask("Удалить сценарий", r.name)) act("delete", r.id);
            }}
          >
            Удалить
          </Button>
        </div>
      ))}
    </article>
  );
}
