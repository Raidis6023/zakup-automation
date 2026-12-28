"use client";

import { displayNumber, exactNumber } from "@/lib/number-display";
import { marketCode, onRead, track } from "@/lib/usage/client";

import { useEffect, useMemo, useRef, useState } from "react";
import Button from "@/app/ui/Button";
import CloseButton from "@/app/ui/CloseButton";
import ProductDetailsDialog from "@/app/ui/ProductDetailsDialog";
import ProductPhotoPreview, { type PhotoPreview } from "@/app/ui/ProductPhotoPreview";
import MetricsStrip from "@/app/ui/MetricsStrip";
import PeriodPicker from "@/app/ui/PeriodPicker";
import SkuProductPhoto, { useSkuCatalogPhotos } from "./SkuProductPhoto";
import { photoUrls } from "@/lib/products/catalog-photo-urls";
import {
  globalFlags, localStatuses, markets, isSkuDate, krasnoyarskToday, periodDays, skuDay,
  type CatalogArticle, type GlobalFlag, type LocalStatus, type Market, type PeriodMetrics,
} from "@/lib/sku-list/model";

type DisplayRow = {
  key: string; enot: string | null; article: string; name: string | null;
  cards: CatalogArticle[]; revenue: number | null; purchases: number | null;
};
import { setProcurementSource } from "../zakup/reference/actions";
type StatusChange = { flag: GlobalFlag; enabled: boolean } | { marketplace: Market; status: LocalStatus };
type Sort = "enot" | "sku" | "article" | "name" | "revenue" | "purchases";

const number = new Intl.NumberFormat("ru-RU");
const emptyCatalog: CatalogArticle[] = [];
const moneyText = (value: number | null) => value === null ? "—" : displayNumber(value, "amount", "₽");
const purchasesText = (value: number | null) => value === null ? "—" : number.format(value) + " шт.";
const keyOf = (card: CatalogArticle) => card.marketplace + ":" + card.item;
function sum(values: (number | null)[]) {
  const numeric = values.filter((value): value is number => value !== null);
  return numeric.length ? numeric.reduce((total, value) => total + value, 0) : null;
}

export default function SkuListTabsClient({ catalog, initialFrom, initialTo, marketScope, canEditStatus, canStop }: {
  canStop?: boolean;
  canEditStatus: boolean;
  marketScope?:Market|null;
  catalog: CatalogArticle[] | null; initialFrom: string; initialTo: string;
}) {
  const [cards, setCards] = useState(catalog ?? emptyCatalog);
  const [activeTab, setActiveTab] = useState<"all" | Market>(marketScope??"all");
  const [period, setPeriod] = useState({ from: initialFrom, to: initialTo });
  const { from, to } = period;
  const [loadedPeriod, setLoadedPeriod] = useState<{ from: string; to: string; metrics: PeriodMetrics } | null>(null);
  const [periodError, setPeriodError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  useEffect(() => {
    const term = new URLSearchParams(location.search).get("taskProduct");
    if (term) setSearchQuery(term);
  }, []);
  const [statusFilter, setStatusFilter] = useState<LocalStatus | GlobalFlag | "Снят с закупки" | "all">("all");
  const [sort, setSort] = useState<Sort>("revenue");
  const [descending, setDescending] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const savingRef = useRef(false);
  const [preview, setPreview] = useState<DisplayRow | null>(null);
  const [photoPreview, setPhotoPreview] = useState<PhotoPreview | null>(null);
  const [statusProduct, setStatusProduct] = useState<DisplayRow | null>(null);
  const statusDialog = useRef<HTMLDialogElement>(null);
  const statusEnot = statusProduct?.enot;
  const statusCards = statusProduct
    ? statusEnot ? cards.filter(card => card.enot === statusEnot) : statusProduct.cards
    : [];
  const statusFlags = statusCards[0]?.flags ?? [];
  const statusMarkets = markets.filter(market => activeTab === "all" || market.id === activeTab);
  const catalogPhotos = useSkuCatalogPhotos();
  const byEnot = useMemo(() => {
    const groups = new Map<string, CatalogArticle[]>();
    for (const card of cards) {
      if (!card.enot) continue;
      const group = groups.get(card.enot);
      if (group) group.push(card);
      else groups.set(card.enot, [card]);
    }
    return groups;
  }, [cards]);

  function productPhoto(row: DisplayRow, large = false) {
    const related = row.enot ? byEnot.get(row.enot) ?? [] : [];
    const candidates = [...new Set([...row.cards, ...related])];
    const keys = candidates.filter(card => card.marketplace !== "warehouse" && /^[^\p{Cc}]{1,160}$/u.test(card.item)).map(keyOf);
    const fallback = !marketScope && row.enot && /^[\p{L}\p{N}_. -]{1,120}$/u.test(row.enot)
      ? ["enot:" + row.enot] : [];
    const urls = [...new Set([
      ...photoUrls(candidates.map(card => card.photo)),
      ...[...keys, ...fallback].flatMap(key => catalogPhotos.photos[key] ?? []),
    ])].filter(url => !catalogPhotos.failed.has(url));
    const requests = keys.every(key => catalogPhotos.finished.has(key)) ? fallback : keys;
    return <SkuProductPhoto large={large} urls={urls} pending={requests.some(key => !catalogPhotos.finished.has(key))}
      onExhausted={() => catalogPhotos.requestPhotos(requests)} onFail={catalogPhotos.markFailed}
      onPreview={large ? undefined : setPhotoPreview} />;
  }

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
          if (!controller.signal.aborted) setLoadedPeriod({ from, to, metrics });
        })
        .catch(() => {
          if (!controller.signal.aborted) setPeriodError("Не удалось загрузить выручку и выкупы за период.");
        });
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [catalog, from, to, valid]);

  const metrics = valid && loadedPeriod?.from === from && loadedPeriod.to === to ? loadedPeriod.metrics : null;
  const rows = useMemo(() => {
    const groups = new Map<string, CatalogArticle[]>();
    const indexes = new Map(markets.map(market => [market.id, new Map(metrics?.[market.id].rows.map(row => [row.item, row]))]));
    for (const card of cards) {
      if (activeTab !== "all" && card.marketplace !== activeTab) continue;
      if (card.procurementOnly && !searchQuery.trim() && statusFilter !== "Сезонный" && statusFilter !== "FBS" && statusFilter !== "Снят с закупки") continue;
      const key = activeTab === "all" && card.enot ? card.enot : keyOf(card);
      const group = groups.get(key);
      if (group) group.push(card);
      else groups.set(key, [card]);
    }
    const query = searchQuery.trim().toLocaleLowerCase("ru");
    return [...groups].flatMap(([key, group]): DisplayRow[] => {
      const first = group[0];
      if (statusFilter !== "all" && !group.some(card =>
        (statusFilter==="Снят с закупки" && card.supply?.source==="stopped") || card.status === statusFilter || card.flags.some(flag => flag === statusFilter))) return [];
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

  const tableRef = useRef<HTMLTableElement>(null);
  const pendingUsage = useRef<"search" | "market" | "reset" | "status" | null>(null);
  useEffect(() => {
    if (tableRef.current && catalog) return onRead(tableRef.current, () => track("sku.list", "read"));
  }, [catalog]);
  useEffect(() => {
    const action = pendingUsage.current;
    if (!action || !catalog) return;
    const timer = setTimeout(() => {
      if (!document.hidden && tableRef.current?.getClientRects().length) {
        track(action === "search" ? "sku.search" : "sku.filter", action, rows.length ? "result" : "empty",
          { market: marketCode(activeTab), reason: rows.length ? undefined : "empty" });
      }
      pendingUsage.current = null;
    }, action === "search" ? 650 : 0);
    return () => clearTimeout(timer);
  }, [activeTab, statusFilter, searchQuery, rows.length, catalog]);
  useEffect(() => {
    if (preview) track("sku.preview", "open", "result", { market: marketCode(activeTab),
      reason: preview.enot ? undefined : "unlinked" });
  }, [preview, activeTab]);

  async function save(enot: string, change: StatusChange) {
    if (!canEditStatus) return;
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

  async function stopPurchase() {
    const supply=statusCards[0]?.supply;
    if(!canStop || !statusEnot || !supply || savingRef.current ||
      !window.confirm("Снять "+statusEnot+" с закупки на всех площадках? Продажи и история сохранятся.")) return;
    savingRef.current=true;
    setSaving(statusEnot);
    setStatusError("");
    try {
      const problem=await setProcurementSource(statusEnot,"stopped",null,supply.version);
      if(problem) setStatusError(problem);
      else setCards(rows=>rows.map(c=>c.enot===statusEnot ? {...c,supply:{source:"stopped",version:null}} : c));
    } catch { setStatusError("Не удалось снять товар с закупки."); }
    finally { savingRef.current=false;setSaving(null); }
  }

  function sortButton(label: string, key: Sort) {
    return <button type="button" className="sku-list-sort-button" onClick={() => {
        if (sort === key) setDescending(!descending);
        else { setSort(key); setDescending(key === "revenue" || key === "purchases"); }
      }}>{label}{sort === key ? (descending ? " ↓" : " ↑") : ""}</button>;
  }

  function sortHeading(label: string, key: Sort, className?: string) {
    return <th scope="col" className={className} aria-sort={sort === key ? descending ? "descending" : "ascending" : undefined}>
      {sortButton(label, key)}
    </th>;
  }

  function statusButton(row: DisplayRow) {
    return <Button variant="secondary" className="sku-list-status-button" aria-haspopup="dialog" data-usage="sku.status"
      onClick={() => { setStatusError(""); setStatusProduct(row); }}>
      {row.cards.some(card=>card.supply?.source==="stopped") ? "Снят с закупки" : "Статусы и признаки"}
    </Button>;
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
          {[{ id: "all", label: "Все площадки" }, ...markets].filter(market=>!marketScope || market.id===marketScope).map(market => {
            const id = market.id as typeof activeTab;
            return <button type="button" key={id} aria-pressed={activeTab === id}
              className={`sku-list-tab sku-list-tab--${id === "yandex_market" ? "yandex" : id}${activeTab === id ? " sku-list-tab--active" : ""}`}
              onClick={() => {
                if (id !== activeTab || statusFilter !== "all") pendingUsage.current = id === "all" ? "reset" : "market";
                setActiveTab(id); setStatusFilter("all");
              }}>{market.label}</button>;
          })}
        </div>
        <div className="sku-list-period-controls">
          <PeriodPicker label="Список артикулов" period={period} yesterday={skuDay(today, -1)}
            maxDate={today} onChange={setPeriod} />
        </div>
        <div className="sku-list-filters">
          <label className="sku-list-search">
            <input className="workspace-search-field" placeholder="Поиск товара" aria-label="Поиск товара в списке артикулов" type="search" autoComplete="off" value={searchQuery}
              data-usage="sku.search" onInput={event => { pendingUsage.current = event.currentTarget.value.trim() ? "search" : null; }}
              onChange={event => setSearchQuery(event.target.value)} />
          </label>
          <label className="sku-list-filter-status">
            <select aria-label="Фильтр по статусу товара" value={statusFilter} data-usage="sku.filter"
              onChange={event => {
                pendingUsage.current = event.target.value === "all" ? "reset" : "status";
                setStatusFilter(event.target.value as typeof statusFilter);
              }}>
              <option value="all">Все статусы</option>
              {[...localStatuses, ...globalFlags, "Снят с закупки"].map(status => <option key={status}>{status}</option>)}
            </select>
          </label>
        </div>
      </div>
      {catalog && valid && !periodError && !metrics
        ? <p className="sku-list-summary-loading" role="status">Загружаем выручку и выкупы…</p>
        : <MetricsStrip className="sku-list-summary" items={[
          {label:"Выручка",value:moneyText(sum(rows.map(row => row.revenue)))},
          {label:"Выкупы",value:purchasesText(sum(rows.map(row => row.purchases)))},
        ]}/>}
      {catalog && (!valid ? <p role="alert">Выберите период до 366 дней включительно.</p>
        : periodError ? <p role="alert">{periodError}</p>
          : gaps.length > 0 && <p className="sku-list-data-gaps" role="status">Покрытие периода · {gaps.join("; ")}</p>)}
      {statusError && !statusProduct && <p className="sku-list-status-error" role="alert">{statusError}</p>}

      <div className="sku-list-table-card">
        <div className="sku-list-table-scroll">
          <div className="sku-list-table-inner">
            <table className="sku-list-table" ref={tableRef}>
              <colgroup>
                <col className="sku-list-col-enot" /><col className="sku-list-col-status" />
                {activeTab !== "all" && <><col className="sku-list-col-sku" /><col className="sku-list-col-seller" /></>}
                <col className={activeTab === "all" ? "sku-list-col-product-all" : "sku-list-col-product"} /><col className="sku-list-col-number" /><col className="sku-list-col-number" />
              </colgroup>
              <thead><tr>
                {sortHeading("ЕНОТ", "enot", "sku-wide")}<th scope="col" className="sku-wide">Статус</th>
                {activeTab !== "all" && <>{sortHeading("SKU", "sku", "sku-wide")}{sortHeading("Артикул продавца", "article", "sku-wide")}</>}
                <th scope="col" aria-sort={sort === "name" ? descending ? "descending" : "ascending" : undefined}>
                  <div className="sku-name-sorts">
                    {sortButton("Товар", "name")}
                    <div className="sku-compact">
                      {sortButton("ЕНОТ", "enot")}
                      {activeTab !== "all" && <>{sortButton("SKU", "sku")}{sortButton("Артикул", "article")}</>}
                    </div>
                  </div>
                </th>
                {sortHeading("Выручка, ₽", "revenue")}{sortHeading("Выкупы, шт.", "purchases")}
              </tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={activeTab === "all" ? 5 : 7}>
                  {catalog ? "По заданным условиям товары не найдены"
                    : <span role="alert">Не удалось загрузить список артикулов и остатки.</span>}
                </td></tr>}
                {rows.map(row => <tr key={row.key}>
                  <td className="sku-wide">{row.enot ?? "—"}</td>
                  <td className="sku-list-status-cell sku-wide">{statusButton(row)}</td>
                  {activeTab !== "all" && <><td className="sku-wide">{row.cards[0].sku ?? "—"}</td><td className="sku-wide">{row.article}</td></>}
                  <td><button type="button" className="sku-product-open" aria-haspopup="dialog" data-usage="sku.preview"
                    onClick={() => { setPhotoPreview(null); setPreview(row); }}>
                    {productPhoto(row)}<span>{row.name ?? row.article}</span>
                  </button>
                    <div className="sku-compact sku-meta">
                      <span>ЕНОТ {row.enot ?? "—"}</span>
                      {activeTab !== "all" && <><span>SKU {row.cards[0].sku ?? "—"}</span><span>Арт. {row.article}</span></>}
                      {statusButton(row)}
                    </div>
                  </td>
                  <td className="sku-list-number-cell" title={exactNumber(row.revenue)}>{displayNumber(row.revenue,"amount")}</td><td className="sku-list-number-cell">{displayNumber(row.purchases,"count")}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {photoPreview && <ProductPhotoPreview photo={photoPreview} onClose={() => setPhotoPreview(null)}/>}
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
              {statusCards.some(c => c.procurementOnly) && <small>Справочник закупа · нет остатков в основном списке</small>}
            </div>
            <CloseButton onClick={closeStatuses} aria-label="Закрыть статусы и признаки"/>
          </header>
          <div className="sku-list-status-markets" role="group" aria-label="Статусы на маркетплейсах">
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
                      disabled={!canEditStatus || !statusEnot || saving !== null}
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
          {!marketScope && <div className="sku-list-flags" role="group" aria-label="FBS и сезонность">
            {globalFlags.map(flag => <label key={flag}>
              <input type="checkbox" checked={statusFlags.includes(flag)} disabled={!canEditStatus || !statusEnot || saving !== null}
                onChange={event => { if (statusEnot) void save(statusEnot, { flag, enabled: event.target.checked }); }} />
              {flag}
            </label>)}
          </div>}
          {statusCards[0]?.supply?.source==="stopped"
            ? <p>Снят с закупки на всех площадках.{canStop && " Вернуть можно в справочнике закупа."}</p>
            : canStop && statusCards[0]?.supply && <Button variant="secondary" disabled={saving!==null}
                onClick={()=>void stopPurchase()}>Снять с закупки</Button>}
          {canEditStatus && !statusEnot && <p className="sku-list-status-note">Чтобы изменить статусы и признаки, привяжите товар к ЕНОТу.</p>}
          {statusError && <p className="sku-list-status-error" role="alert">{statusError}</p>}
        </article>}
      </dialog>
      {preview && <ProductDetailsDialog title={preview.name ?? preview.article} onClose={() => setPreview(null)}>
        <div className="sku-product-preview">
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
        </div>
      </ProductDetailsDialog>}
    </section>
  );
}
