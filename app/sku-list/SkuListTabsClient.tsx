"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Button from "@/app/ui/Button";
import CloseButton from "@/app/ui/CloseButton";
import MetricsStrip from "@/app/ui/MetricsStrip";
import { DateField } from "@/app/ui/WorkspaceDateFields";
import SkuProductPhoto, { useSkuCatalogPhotos } from "./SkuProductPhoto";
import { photoUrls } from "@/lib/products/catalog-photo-urls";
import {
  globalFlags, localStatuses, markets, isSkuDate, krasnoyarskToday, periodDays,
  type CatalogArticle, type GlobalFlag, type LocalStatus, type Market, type PeriodMetrics,
} from "@/lib/sku-list/model";

type DisplayRow = {
  key: string; enot: string | null; article: string; name: string | null;
  cards: CatalogArticle[]; revenue: number | null; purchases: number | null;
};
type StatusChange = { flag: GlobalFlag; enabled: boolean } | { marketplace: Market; status: LocalStatus };
type Sort = "enot" | "sku" | "article" | "name" | "revenue" | "purchases";

const number = new Intl.NumberFormat("ru-RU");
const emptyCatalog: CatalogArticle[] = [];
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const moneyText = (value: number | null) => value === null ? "—" : money.format(value);
const purchasesText = (value: number | null) => value === null ? "—" : number.format(value) + " шт.";
const keyOf = (card: CatalogArticle) => card.marketplace + ":" + card.item;
function sum(values: (number | null)[]) {
  const numeric = values.filter((value): value is number => value !== null);
  return numeric.length ? numeric.reduce((total, value) => total + value, 0) : null;
}

export default function SkuListTabsClient({ catalog, initialFrom, initialTo }: {
  catalog: CatalogArticle[] | null; initialFrom: string; initialTo: string;
}) {
  const [cards, setCards] = useState(catalog ?? emptyCatalog);
  const [activeTab, setActiveTab] = useState<"all" | Market>("all");
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [period, setPeriod] = useState<{ from: string; to: string; metrics: PeriodMetrics } | null>(null);
  const [periodError, setPeriodError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<LocalStatus | GlobalFlag | "all">("all");
  const [sort, setSort] = useState<Sort>("revenue");
  const [descending, setDescending] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const savingRef = useRef(false);
  const [preview, setPreview] = useState<DisplayRow | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [statusProduct, setStatusProduct] = useState<DisplayRow | null>(null);
  const statusDialog = useRef<HTMLDialogElement>(null);
  const statusEnot = statusProduct?.enot;
  const statusCards = statusProduct
    ? statusEnot ? cards.filter(card => card.enot === statusEnot) : statusProduct.cards
    : [];
  const statusFlags = statusCards[0]?.flags ?? [];
  const statusMarkets = markets.filter(market => activeTab === "all" || market.id === activeTab);
  const catalogPhotos = useSkuCatalogPhotos();

  function productPhoto(row: DisplayRow, large = false) {
    const candidates = row.cards.filter(card => card.marketplace !== "warehouse");
    const keys = candidates.map(keyOf);
    const urls = [...new Set([
      ...photoUrls(row.cards.map(card => card.photo)),
      ...keys.flatMap(key => catalogPhotos.photos[key] ?? []),
    ])].filter(url => !catalogPhotos.failed.has(url));
    return <SkuProductPhoto large={large} urls={urls} pending={keys.some(key => !catalogPhotos.finished.has(key))}
      onExhausted={() => catalogPhotos.requestPhotos(keys)} onFail={catalogPhotos.markFailed} />;
  }

  useEffect(() => {
    if (preview && !dialog.current?.open) dialog.current?.showModal();
  }, [preview]);

  useEffect(() => {
    if (statusProduct && !statusDialog.current?.open) statusDialog.current?.showModal();
  }, [statusProduct]);

  function closeStatuses() {
    statusDialog.current?.close();
    setStatusProduct(null);
  }

  const today = krasnoyarskToday();
  const valid = isSkuDate(from) && isSkuDate(to) && from <= to && to <= today && periodDays(from, to) <= 366;
  useEffect(() => {
    if (!valid || !catalog) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setPeriodError("");
      fetch("/api/sku-list/period?" + new URLSearchParams({ from, to }), { signal: controller.signal })
        .then(async response => {
          if (!response.ok) throw new Error("Не удалось загрузить выручку и выкупы за период.");
          const metrics: PeriodMetrics = await response.json();
          if (!controller.signal.aborted) setPeriod({ from, to, metrics });
        })
        .catch(() => {
          if (!controller.signal.aborted) setPeriodError("Не удалось загрузить выручку и выкупы за период.");
        });
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [catalog, from, to, valid]);

  const metrics = valid && period?.from === from && period?.to === to ? period.metrics : null;
  const rows = useMemo(() => {
    const groups = new Map<string, CatalogArticle[]>();
    const indexes = new Map(markets.map(market => [market.id, new Map(metrics?.[market.id].rows.map(row => [row.item, row]))]));
    for (const card of cards) {
      if (activeTab !== "all" && card.marketplace !== activeTab) continue;
      const key = activeTab === "all" && card.enot ? card.enot : keyOf(card);
      const group = groups.get(key);
      if (group) group.push(card);
      else groups.set(key, [card]);
    }
    const query = searchQuery.trim().toLocaleLowerCase("ru");
    return [...groups].flatMap(([key, group]): DisplayRow[] => {
      const first = group[0];
      if (statusFilter !== "all" && !group.some(card =>
        card.status === statusFilter || card.flags.some(flag => flag === statusFilter))) return [];
      if (query && !group.some(card => [card.enot, card.sku, card.article, card.name].some(value =>
        value?.toLocaleLowerCase("ru").includes(query)))) return [];
      const value = (metric: "revenue" | "purchases") => sum(group.map(card => {
        if (card.marketplace === "warehouse" || !metrics) return null;
        const report = metrics[card.marketplace];
        const days = metric === "revenue" ? report.revenueDays : report.purchaseDays;
        return days ? Number(indexes.get(card.marketplace)?.get(card.item)?.[metric] ?? 0) : null;
      }));
      return [{
        key, enot: first.enot, article: first.article, name: group.find(card => card.name)?.name ?? null,
        cards: group,
        revenue: value("revenue"), purchases: value("purchases"),
      }];
    }).sort((a, b) => {
      const left = sort === "sku" ? a.cards[0].sku : a[sort];
      const right = sort === "sku" ? b.cards[0].sku : b[sort];
      if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
      const result = typeof left === "number" && typeof right === "number"
        ? left - right : String(left).localeCompare(String(right), "ru", { numeric: true });
      return descending ? -result : result;
    });
  }, [activeTab, cards, metrics, searchQuery, statusFilter, sort, descending]);

  async function save(enot: string, change: StatusChange) {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(enot);
    setStatusError("");
    try {
      const response = await fetch("/api/sku-list/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ masterCode: enot, ...change }),
      });
      if (!response.ok) throw Error();
      setCards(previous => previous.map(card => {
        if (card.enot !== enot) return card;
        if ("flag" in change) {
          return { ...card, flags: change.enabled
            ? [...new Set([...card.flags, change.flag])] : card.flags.filter(flag => flag !== change.flag) };
        }
        return card.marketplace === change.marketplace ? { ...card, status: change.status } : card;
      }));
    } catch {
      setStatusError("Не удалось сохранить статус товара.");
    } finally {
      savingRef.current = false;
      setSaving(null);
    }
  }

  function sortHeading(label: string, key: Sort, className?: string) {
    return <th scope="col" className={className} aria-sort={sort === key ? descending ? "descending" : "ascending" : undefined}>
      <button type="button" className="sku-list-sort-button" onClick={() => {
        if (sort === key) setDescending(!descending);
        else { setSort(key); setDescending(key === "revenue" || key === "purchases"); }
      }}>{label}{sort === key ? (descending ? " ↓" : " ↑") : ""}</button>
    </th>;
  }

  const selected = markets.filter(market => activeTab === "all" || market.id === activeTab);
  const gaps = metrics ? selected.flatMap(({ id, label }) => {
    const days = periodDays(from, to);
    const report = metrics[id];
    if (report.unavailable) return [label + " · источник недоступен"];
    if (report.revenueDays === days && report.purchaseDays === days) return [];
    return [label + " · выручка " + report.revenueDays + "/" + days + " дн., выкупы " + report.purchaseDays + "/" + days + " дн."];
  }) : [];

  return (
    <section className="sku-list-table-shell" aria-label="Артикулы в наличии">
      <div className="sku-list-toolbar">
        <div className="sku-list-tabs" aria-label="Площадки">
          {[{ id: "all", label: "Все площадки" }, ...markets].map(market => {
            const id = market.id as typeof activeTab;
            return <button type="button" key={id} aria-pressed={activeTab === id}
              className={`sku-list-tab sku-list-tab--${id === "yandex_market" ? "yandex" : id}${activeTab === id ? " sku-list-tab--active" : ""}`}
              onClick={() => { setActiveTab(id); setStatusFilter("all"); }}>{market.label}</button>;
          })}
        </div>
        <div className="sku-list-period-controls">
          <div className="sku-list-period-control"><span>С</span><DateField value={from} max={to}
            aria-label="Начало периода" onChange={event => setFrom(event.target.value)} /></div>
          <div className="sku-list-period-control"><span>По</span><DateField value={to} min={from} max={today}
            aria-label="Конец периода" onChange={event => setTo(event.target.value)} /></div>
        </div>
        <div className="sku-list-filters">
          <label className="sku-list-search">
            <input className="workspace-search-field" aria-label="Поиск товара в списке артикулов" type="search" autoComplete="off" value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)} />
          </label>
          <label className="sku-list-filter-status">
            <select aria-label="Фильтр по статусу товара" value={statusFilter}
              onChange={event => setStatusFilter(event.target.value as typeof statusFilter)}>
              <option value="all">Все статусы</option>
              {[...localStatuses, ...globalFlags].map(status => <option key={status}>{status}</option>)}
            </select>
          </label>
        </div>
      </div>
      <MetricsStrip className="sku-list-summary" items={[
        {label:"Выручка",value:moneyText(sum(rows.map(row => row.revenue)))},
        {label:"Выкупы",value:purchasesText(sum(rows.map(row => row.purchases)))},
      ]}/>

      {catalog && (!valid ? <p role="alert">Выберите период до 366 дней включительно.</p>
        : periodError ? <p role="alert">{periodError}</p>
          : !metrics ? <p role="status">Загружаем выручку и выкупы…</p>
            : gaps.length > 0 && <p className="sku-list-data-gaps" role="status">Покрытие периода · {gaps.join("; ")}</p>)}
      {statusError && !statusProduct && <p className="sku-list-status-error" role="alert">{statusError}</p>}

      <div className="sku-list-table-card">
        <div className="sku-list-table-scroll">
          <div className="sku-list-table-inner">
            <table className="sku-list-table">
              <colgroup>
                <col className="sku-list-col-enot" /><col className="sku-list-col-status" />
                {activeTab !== "all" && <><col className="sku-list-col-sku" /><col className="sku-list-col-seller" /></>}
                <col className={activeTab === "all" ? "sku-list-col-product-all" : "sku-list-col-product"} /><col className="sku-list-col-number" /><col className="sku-list-col-number" />
              </colgroup>
              <thead><tr>
                {sortHeading("ЕНОТ", "enot")}<th scope="col">Статус</th>
                {activeTab !== "all" && <>{sortHeading("SKU", "sku")}{sortHeading("Артикул продавца", "article")}</>}
                {sortHeading("Товар", "name")}{sortHeading("Выручка, ₽", "revenue")}{sortHeading("Выкупы, шт.", "purchases")}
              </tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={activeTab === "all" ? 5 : 7}>
                  {catalog ? "По заданным условиям товары не найдены"
                    : <span role="alert">Не удалось загрузить список артикулов и остатки.</span>}
                </td></tr>}
                {rows.map(row => <tr key={row.key}>
                  <td>{row.enot ?? "—"}</td>
                  <td className="sku-list-status-cell">
                    <Button variant="secondary" className="sku-list-status-button" aria-haspopup="dialog"
                      onClick={() => { setStatusError(""); setStatusProduct(row); }}>
                      Статусы и признаки
                    </Button>
                  </td>
                  {activeTab !== "all" && <><td>{row.cards[0].sku ?? "—"}</td><td>{row.article}</td></>}
                  <td><button type="button" className="sku-product-open" onClick={() => setPreview(row)}>
                    {productPhoto(row)}<span>{row.name ?? row.article}</span>
                  </button></td>
                  <td className="sku-list-number-cell">{moneyText(row.revenue)}</td><td className="sku-list-number-cell">{purchasesText(row.purchases)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <dialog ref={statusDialog} className="sku-list-status-dialog" aria-labelledby="sku-list-status-title"
        onCancel={event => { event.preventDefault(); closeStatuses(); }}
        onClick={event => { if (event.target === event.currentTarget) closeStatuses(); }}>
        {statusProduct && <article>
          <header>
            <div>
              <h2 id="sku-list-status-title">Статусы и признаки</h2>
              <p>{statusProduct.name ?? statusProduct.article}</p>
              {activeTab !== "all" && <small>Артикул {statusProduct.article || "—"}</small>}
              <small>ЕНОТ {statusEnot || "—"}</small>
            </div>
            <CloseButton onClick={closeStatuses} aria-label="Закрыть статусы и признаки"/>
          </header>
          <div className="sku-list-status-markets">
            {statusMarkets.map(market => {
              const card = statusCards.find(item => item.marketplace === market.id);
              return <div key={market.id}>
                {card ? <label>
                  <span>{market.label}</span>
                  <span className="sku-list-status-control" data-status={card.status}>
                    <span className="sku-list-status-sizing" aria-hidden="true">
                      {localStatuses.map(status => <span key={status}>{status}</span>)}
                    </span>
                    <select className="sku-list-status-select" value={card.status}
                      disabled={!statusEnot || saving !== null}
                      onChange={event => {
                        if (statusEnot) void save(statusEnot, {
                          marketplace: market.id, status: event.target.value as LocalStatus,
                        });
                      }}>
                      {localStatuses.map(status => <option key={status}>{status}</option>)}
                    </select>
                  </span>
                </label> : <div><span>{market.label}</span><small>Нет позиции</small></div>}
              </div>;
            })}
          </div>
          <div className="sku-list-flags" role="group" aria-label="FBS и сезонность">
            {globalFlags.map(flag => <label key={flag}>
              <input type="checkbox" checked={statusFlags.includes(flag)} disabled={!statusEnot || saving !== null}
                onChange={event => { if (statusEnot) void save(statusEnot, { flag, enabled: event.target.checked }); }} />
              {flag}
            </label>)}
          </div>
          {!statusEnot && <p className="sku-list-status-note">Чтобы изменить статусы и признаки, привяжите товар к ЕНОТу.</p>}
          {statusError && <p className="sku-list-status-error" role="alert">{statusError}</p>}
        </article>}
      </dialog>
      <dialog ref={dialog} className="sku-product-preview" aria-label="Сведения о товаре"
        onClose={() => setPreview(null)}
        onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
        {preview && <article>
          <header><h2>{preview.name ?? preview.article}</h2>
            <button type="button" className="home-icon-button" onClick={() => dialog.current?.close()}
              aria-label="Закрыть сведения">×</button></header>
          {productPhoto(preview, true)}
          <dl>
            <div><dt>ЕНОТ</dt><dd>{preview.enot ?? "—"}</dd></div>
            {preview.cards.map(card => <div key={keyOf(card)}>
              <dt>{markets.find(market => market.id === card.marketplace)?.label ?? "Артикул"}</dt>
              <dd>{card.article}{card.sku && card.sku !== card.article ? ` · SKU ${card.sku}` : ""}</dd>
            </div>)}
            <div><dt>Выручка</dt><dd>{moneyText(preview.revenue)}</dd></div>
            <div><dt>Выкупы</dt><dd>{purchasesText(preview.purchases)}</dd></div>
          </dl>
        </article>}
      </dialog>
    </section>
  );
}
