"use client";
import Button from "@/app/ui/Button";
import WorkspaceCollapsiblePanel from "@/app/WorkspaceCollapsiblePanel";
import { ChoiceField, DateField } from "@/app/ui/WorkspaceDateFields";
import { useEffect, useState } from "react";
import { VED_TARIFFS, type VedTariffKey, type TariffRow } from "@/lib/ved-calculation/tariffs";
import "@/app/ui/info-disclosure.css";
import "./ved-tariffs.css";

type Response = {
  ok: boolean;
  error?: string;
  canEdit?: boolean;
  selected?: Partial<Record<VedTariffKey,TariffRow>>;
  history?: TariffRow[];
  fxError?: string | null;
};
const editableGroups = ["Контейнеры и фуры","Логистика","Разовые расходы","Налоги"] as const;
const groups = ["Курсы", ...editableGroups] as const;
const historyGroups = [{value:"",label:"Все разделы"}, ...editableGroups.map(group => ({value:group,label:group}))];
const groupFor = (section: string) => section === "Контейнер" || section === "Фуры" ? "Контейнеры и фуры" : section;
const byKey = new Map(VED_TARIFFS.map(item => [item.key,item]));
const fmt = (n: number, currency = false) => new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: currency ? 2 : 0, maximumFractionDigits: currency ? 2 : 6,
}).format(n);
const today = () => new Date().toLocaleDateString("sv-SE",{timeZone:"Europe/Moscow"});

export default function VedTariffEditor() {
  const [date,setDate] = useState(today);
  const [revision,setRevision] = useState(0);
  const [data,setData] = useState<Response | null>(null);
  const [loading,setLoading] = useState(true);
  const [loadError,setLoadError] = useState("");
  const [saveError,setSaveError] = useState("");
  const [saving,setSaving] = useState(false);
  const [editing,setEditing] = useState(false);
  const [key,setKey] = useState<VedTariffKey | null>(null);
  const [amount,setAmount] = useState("");
  const [effectiveFrom,setEffectiveFrom] = useState(today);
  const [reason,setReason] = useState("");
  const [groupFilter,setGroupFilter] = useState("");
  const [historySearch,setHistorySearch] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    fetch("/api/ved-tariffs?asOf=" + encodeURIComponent(date) + "&history=1", {cache:"no-store",signal:controller.signal})
      .then(async res => {
        const payload = await res.json() as Response;
        if (!res.ok || !payload.ok) throw Error(payload.error || "Ошибка загрузки справочника");
        if (!controller.signal.aborted) setData(payload);
      }).catch(error => {
        if (!controller.signal.aborted) { setData(null); setLoadError(error.message); }
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [date,revision]);

  function edit(itemKey: VedTariffKey, row?: TariffRow) {
    setKey(itemKey);
    setAmount(row ? String(row.amount) : "");
    setEffectiveFrom(today());
    setReason("");
    setSaveError("");
  }

  async function save() {
    if (!key || saving) return;
    const value = Number(amount.trim().replace(",","."));
    if (!amount.trim() || !Number.isFinite(value) || value < 0) {
      setSaveError("Введите корректное неотрицательное значение");
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      const res = await fetch("/api/ved-tariffs",{
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({key,amount:value,effectiveFrom,reason}),
      });
      const payload = await res.json() as Response;
      if (!res.ok || !payload.ok) throw Error(payload.error || "Не удалось сохранить");
      setEditing(false);
      setKey(null);
      setDate(effectiveFrom);
      setRevision(value => value + 1);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Ошибка сохранения");
    } finally { setSaving(false); }
  }

  const search = historySearch.trim().toLocaleLowerCase("ru");
  const history = (data?.history ?? []).filter(row => {
    const item = byKey.get(row.tariff_key);
    return (!groupFilter || groupFor(item?.section ?? "") === groupFilter)
      && (!search || (item?.title ?? row.tariff_key).toLocaleLowerCase("ru").includes(search));
  });
  return <article className="ved-module-panel ved-tariffs">
    <div className="ved-tariffs-top">
      <div><h2>Единые справочники тарифов</h2><p>Каждая редакция сохраняется отдельно с датой действия. Старые расчёты не пересчитываются.</p></div>
      <div className="ved-tariffs-tools">
        {data?.canEdit && <Button variant="secondary" aria-pressed={editing} disabled={loading || saving} onClick={() => {
          setEditing(!editing); setKey(null); setSaveError("");
        }}>{editing ? "Завершить редактирование" : "Редактировать"}</Button>}
        <label className="ved-tariffs-control"><span>Показать значения на дату</span>
          <DateField variant="compact" value={date} onChange={event => { setKey(null); setEditing(false); setDate(event.target.value); }} disabled={saving}/>
        </label>
      </div>
    </div>
    {loadError && <p role="alert" className="ved-tariffs-error">{loadError}</p>}
    {data?.fxError && <p role="alert" className="ved-tariffs-error">Курсы ЦБ недоступны: {data.fxError}.</p>}
    {loading && <p role="status" className="ved-tariffs-muted">Загрузка…</p>}
    <div className="ved-tariffs-groups">
      {groups.map(group => <section key={group} className="ved-tariffs-group">
        <header className="ved-tariffs-group-heading">
          <h3>{group}</h3>
          {group === "Курсы" && <details className="zakup-calc-info ved-currency-info">
            <summary className="zakup-calc-info-trigger" aria-label="Как рассчитываются курсы валют">i</summary>
            <div className="zakup-calc-info-panel">
              <strong className="zakup-calc-info-heading">Курсы валют</strong>
              <dl>
                <div><dt>USD и EUR</dt><dd>Официальный курс ЦБ</dd></div>
                <div><dt>CNY для ВЭД</dt><dd>Официальный курс ЦБ + 1 ₽</dd></div>
                <div><dt>Верхняя панель</dt><dd>CNY по официальному курсу ЦБ без надбавки</dd></div>
              </dl>
            </div>
          </details>}
        </header>
        <div className="ved-tariffs-rows">
          {VED_TARIFFS.filter(item => groupFor(item.section) === group).map(item => {
            const row = data?.selected?.[item.key];
            const active = editing && key === item.key && data?.canEdit;
            return <div className="ved-tariffs-line" key={item.key}>
              <span>{item.title}</span>
              <div className="ved-tariffs-value">
                {active ? <input autoFocus form="ved-tariff-edit" required inputMode="decimal" aria-label={item.title}
                  value={amount} disabled={saving} onChange={event => setAmount(event.target.value)}/>
                  : <strong>{row ? fmt(Number(row.amount),item.section === "Курсы") : "Не установлено"} <small>{row && item.unit}</small></strong>}
                {editing && data?.canEdit && !item.automatic && !active && <Button variant="secondary" className="ved-tariffs-edit-button"
                  onClick={() => edit(item.key,row)} disabled={saving} title="Редактировать" aria-label={"Редактировать " + item.title}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m4 20 4-.8L20 7l-3-3L5 16zM14 7l3 3"/></svg>
                </Button>}
              </div>
              <span className="ved-tariffs-valid">{row ? "с " + row.effective_from + (item.automatic ? " · ЦБ" : "") : item.automatic ? "Нет данных ЦБ" : "Значение не задано"}</span>
              {active && <form id="ved-tariff-edit" className="ved-tariffs-form" onSubmit={event => {event.preventDefault(); void save();}}>
                <label className="ved-tariffs-control"><span>Действует с даты</span>
                  <DateField value={effectiveFrom} onChange={event => setEffectiveFrom(event.target.value)} disabled={saving}/>
                </label>
                <label className="ved-tariffs-control"><span>Примечание</span>
                  <input value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} disabled={saving}/>
                </label>
                <Button type="submit" disabled={saving || !effectiveFrom}>{saving ? "Сохранение…" : "Сохранить"}</Button>
                {saveError && <p role="alert" className="ved-tariffs-error">{saveError}</p>}
              </form>}
            </div>;
          })}
        </div>
      </section>)}
    </div>
    {data?.canEdit && <WorkspaceCollapsiblePanel tone="general" icon="vedOrders" title="История изменений" className="ved-tariffs-history-panel">
      <div className="ved-tariffs-history-filter">
        <div className="ved-tariffs-control">
          <span>Раздел справочника</span>
          <div className="ved-tariffs-history-choice">
            {historyGroups.map(group => <span key={group.value} aria-hidden="true">{group.label}</span>)}
            <ChoiceField variant="field" label="Раздел справочника" value={groupFilter}
              options={historyGroups} onChange={setGroupFilter}/>
          </div>
        </div>
        <input type="search" className="input workspace-search-field" aria-label="Поиск по истории тарифов"
          value={historySearch} onChange={event => setHistorySearch(event.target.value)}/>
      </div>
      <div className="ved-tariffs-history" tabIndex={0} role="region" aria-label="Таблица истории изменений тарифов">
        <table className="ved-tariffs-history-table">
          <thead><tr><th>Изменение</th><th>Значение</th><th>Дата действия</th><th>Примечание</th></tr></thead>
          <tbody>{history.length ? history.map(row => {
            const item = byKey.get(row.tariff_key);
            return <tr key={row.id}><td>{item?.title ?? row.tariff_key}</td>
              <td>{fmt(Number(row.amount),item?.section === "Курсы")} {item?.unit}</td>
              <td><time dateTime={row.effective_from}>{row.effective_from.split("-").reverse().join(".")}</time></td>
              <td>{row.reason || "—"}</td></tr>;
          }) : <tr><td colSpan={4}>Изменений нет</td></tr>}</tbody>
        </table>
      </div>
    </WorkspaceCollapsiblePanel>}
  </article>;
}
