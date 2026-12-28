import { displayNumber } from "@/lib/number-display";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { pageAllowed } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { archivedCodes } from "@/lib/enot-archive";
import AssortmentCatalog, { type AssortmentRow } from "./AssortmentCatalog";
import PageHeader from "@/app/ui/PageHeader";
import ButtonLink from "@/app/ui/ButtonLink";
import { readProcurementAccess } from "@/lib/procurement/access";
import { payloadLimit, reviewDays, vehicles } from "@/lib/procurement/china-plan";
import {
  readPackagingProducts, readProcurementStockSources, readProcurementTransportReferences,
} from "@/lib/procurement/reference-data";
import PackagingCatalog from "./PackagingCatalog";
import "../procurement-workspace.css";

export const dynamic = "force-dynamic";

const tabs = [
  ["packaging", "Товары и упаковка"], ["rules", "Правила расчёта"],
  ["transport", "Транспорт и сроки"], ["stock", "Источники остатков"],
  ["assortment", "Управление ассортиментом"],
] as const;
const cases = [
  ["Продажи", "Берём четыре полные недели и рассчитываем медиану. Если она равна нулю, используем среднее."],
  ["Тренд", "Устойчивый рост повышает темп на 10%. Устойчивое падение снижает темп на 10%, если история подтверждает наличие товара в продаже."],
  ["Отбор товаров", "Учитываем товары с источником «Китай» и включёнными в закуп размещениями. Источник задаёт аналитик во вкладке «Управление ассортиментом». Признак «Сезонный» в списке артикулов исключает ЕНОТ из автоматической закупки."],
  ["Ближайшая потребность", "Позиция попадает в ближайшую закупку, когда до крайнего срока осталось " + reviewDays + " календарных дней или меньше."],
  ["Остаток и поступления", "Запас уменьшается по расчётному темпу продаж и пополняется по будущим датам поставок. Заказы без даты остаются видны в закупе."],
  ["Коробность", "Потребность округляется вверх до целого транспортного короба. Например, 65 штук при вложимости 24 штуки — это 3 короба."],
  ["Данные упаковки", "Для загрузки нужны вложимость, вес и объём транспортного короба. Автоподбор до 20 т. Вручную контейнер можно загрузить до 22 т."],
] as const;
const date = (value?: string | null) => value
  ? new Date(value).toLocaleDateString("ru-RU", { timeZone: "Asia/Krasnoyarsk" }) : "—";
const sameDate = (left: string, right: string) => Date.parse(left) === Date.parse(right);

function CalculationRules() {
  return <section className="section procurement-panel">
    <dl className="procurement-rules">{cases.map(([label, text]) =>
      <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
  </section>;
}

async function TransportReferences() {
  try {
    const tariffs = await readProcurementTransportReferences();
    const volumeKeys = ["usableVolumeM3", "truckVolume90M3", "truckVolume100M3"] as const;
    return <section className="section procurement-panel">
      <div className="procurement-toolbar">
        <h2>Транспорт для заказа в Китай</h2>
        <ButtonLink href="/ved/references" variant="secondary">Справочник ВЭД</ButtonLink>
      </div>
      <div className="procurement-scroll workspace-scrollport" tabIndex={0} role="region" aria-label="Транспорт и сроки">
        <table className="procurement-table">
          <thead><tr><th>Транспорт</th><th>Срок и покрытие, дн.</th><th>Объём в расчёте, м³</th>
            <th>Целевая загрузка, м³</th><th>Минимум, м³</th><th>Объём по ВЭД, м³</th><th>Лимит закупа, кг</th></tr></thead>
          <tbody>{vehicles.map((vehicle, index) => <tr key={vehicle.id}>
            <td>{vehicle.label}</td>
            <td>{vehicle.days} <small>40 производство + {vehicle.id === "container" ? 40 : 30} доставка + 10 буфер</small></td>
            <td>{displayNumber(vehicle.capacity,"shipmentVolume")}</td>
            <td>{displayNumber(vehicle.capacity - 1.5,"shipmentVolume")}–{displayNumber(vehicle.capacity,"shipmentVolume")}</td>
            <td>{displayNumber(vehicle.capacity - 10,"shipmentVolume")}</td>
            <td>{displayNumber(tariffs[volumeKeys[index]]?.amount,"shipmentVolume")}</td>
            <td>{displayNumber(payloadLimit(vehicle.id),"weight")}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>;
  } catch (error) {
    console.error("[PROCUREMENT_TRANSPORT_REFERENCES]", error);
    return <section className="section procurement-panel"><p role="alert">Не удалось загрузить параметры транспорта из справочников ВЭД.</p>
      <ButtonLink href="/ved/references" variant="secondary">Справочник ВЭД</ButtonLink></section>;
  }
}

async function StockSources({canEdit}:{canEdit:boolean}) {
  const { sources, runError } = await readProcurementStockSources();
  return <section className="section procurement-panel">
    <div className="procurement-toolbar">
      <h2>Снимки остатков</h2>
      {canEdit&&<ButtonLink href="/stocks" variant="secondary">Остатки и история изменений</ButtonLink>}
    </div>
    {runError && <p role="alert">Не удалось прочитать даты снимков из последнего расчёта.</p>}
    <div className="procurement-scroll workspace-scrollport" tabIndex={0} role="region" aria-label="Источники остатков">
      <table className="procurement-table">
        <thead><tr><th>Источник</th><th>Последний доступный снимок</th><th>В последнем расчёте</th><th>Состояние</th></tr></thead>
        <tbody>{sources.map(source => <tr key={source.name}>
          <td>{canEdit?<Link href={source.href}>{source.name}</Link>:source.name}</td>
          <td>{date(source.date)}</td><td>{date(source.used)}</td>
          <td>{source.error ? "Не удалось проверить" : !source.date ? "Нет снимка" : !source.used ? "Снимок доступен" :
            sameDate(source.date, source.used) ? "Использован" :
            Date.parse(source.date) > Date.parse(source.used) ? "Есть более свежий снимок" : "Даты отличаются"}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

async function PackagingPanel({ canEdit, edit, missing }: { canEdit: boolean; edit: string; missing: boolean }) {
  try {
    const catalog = await readPackagingProducts();
    return <PackagingCatalog key={(edit || "_") + ":" + missing} {...catalog}
      canEdit={canEdit} initialMissing={missing} initialEnot={edit} />;
  } catch (error) {
    console.error("[PROCUREMENT_PACKAGING_CATALOG]", error);
    return <section className="section procurement-panel"><p role="alert">Не удалось загрузить товары и упаковку.</p></section>;
  }
}

async function AssortmentPanel({ canEdit }: { canEdit: boolean }) {
  try {
    const db = createAdminClient();
    const archived = await archivedCodes(db);
    const rows: AssortmentRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await db.from("proc_assortment_catalog").select("*")
        .order("code").range(offset, offset + 499);
      if (error || !data) throw error;
      rows.push(...data.filter(row => !archived.has(row.code)));
      if (data.length < 500) break;
    }
    return <AssortmentCatalog rows={rows} canEdit={canEdit}/>;
  } catch (error) {
    console.error("[PROCUREMENT_ASSORTMENT]", error);
    return <p role="alert">Не удалось загрузить ассортимент. Проверьте обновление базы.</p>;
  }
}

export default async function ProcurementReferencePage({ searchParams }: {
  searchParams: Promise<{ tab?: string | string[]; edit?: string | string[]; filter?: string | string[] }>;
}) {
  const access = await readProcurementAccess();
  if (!access) redirect("/login");
  if (!pageAllowed(await workScope(), "/zakup/reference")) notFound();

  const params = await searchParams;
  const tab = tabs.find(([key]) => key === params.tab)?.[0] ?? "packaging";
  const edit = typeof params.edit === "string" ? params.edit.slice(0, 64) : "";
  return <main className="page procurement-workspace"><div className="container">
    <PageHeader title="Справочник закупа" />
    <nav className="procurement-reference-tabs" aria-label="Вкладки справочника закупа">
      {tabs.map(([key, label]) => <Link key={key} href={key === "packaging" ? "/zakup/reference" : "/zakup/reference?tab=" + key}
        aria-current={tab === key ? "page" : undefined}>{label}</Link>)}
    </nav>
    {tab === "packaging" && <PackagingPanel canEdit={access.canEdit} edit={edit} missing={params.filter === "missing"} />}
    {tab === "rules" && <CalculationRules />}
    {tab === "transport" && <TransportReferences />}
    {tab === "stock" && <StockSources canEdit={access.canEdit}/>}
    {tab === "assortment" && <AssortmentPanel canEdit={access.canEdit}/>}
  </div></main>;
}
