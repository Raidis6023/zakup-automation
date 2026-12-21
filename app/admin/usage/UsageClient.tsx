"use client";

import { useConfirmAction } from "@/app/ui/ConfirmAction";

import UsageReset from "./UsageReset";
import { appearanceNames } from "@/lib/usage/appearance";
import { Fragment, useEffect, useState } from "react";
import { DateField } from "../../ui/WorkspaceDateFields";
import { availability,byId,catalog,markets,roles,sources,type Tool } from "@/lib/usage/catalog";
import { setEnabled } from "@/lib/usage/client";
import { shift, type UsageReport } from "@/lib/usage/report";

type Data = UsageReport & {production:boolean;today:string;missingSchema?:boolean;local?:boolean};
type Row = Data["rows"][number];
const status:Record<string,string> = {
  private:"Малая группа", gap:"Есть пропуски", off:"Сбор выключен",before:"До запуска",
  checking:"Проверяется",ok:"Работает",unwired:"Не подключён",
};
const dictionary:Record<string,string> = {
  container:"Контейнер",truck_90:"Фура 90 м³",truck_100:"Фура 100 м³",
  ...appearanceNames,...markets,...sources, unknown:"Нет уточнения",read:"Просмотр данных",page:"Вход",admin_page:"Вход в админке",
  diagnose:"Диагностика",command:"Переход",calculate:"Расчёт",search:"Поиск",market:"Площадка",status:"Статус",
  flag:"Признак",result:"Получен результат",reset:"Сброс",open:"Открытие",create:"Создание",submit:"Передача",
  accept:"Приёмка",take:"Взятие в работу",finish:"Завершение",details:"Детали",period:"Смена периода",
  article:"Детализация",start_all:"Запуск очереди",start_stage:"Запуск этапа",start_market:"Запуск площадки",
  pause:"Пауза",resume:"Продолжение",retry_failed:"Повтор ошибок",retry:"Повтор",error:"Ошибка",denied:"Нет прав",
  cancel:"Отмена",partial:"Частичный результат",empty:"Нет совпадений",data:"Нет данных",network:"Ошибка связи",
  permission:"Нет прав",validation:"Не пройдена проверка",unlinked:"Нет связи с ЕНОТ",
};
const sections=Object.fromEntries(catalog.map(t=>[t.section,t.section]));
const options={
  section:["Все разделы",sections], role:["Все роли",roles], market:["Все площадки",markets],
  entry:["Все точки входа",sources], mode:["Оба режима",{work:"Рабочий",admin:"Администратор"}],
  state:["Любая доступность",availability],
} as const;
const date=(d:string)=>d.split("-").reverse().join(".");
const n=(v?:number|null)=>v==null?"—":v.toLocaleString("ru-RU");
const time=(v?:number|null)=>v==null?"—":n(v)+" мс";
function ratio(a:number|null,b:number|null){
  return a==null||b==null?"—":b===0?"Нет подходящих случаев":n(a)+" из "+n(b);
}
function Breakdown({title,items}:{title:string;items:[string,number][]}){
  return <div><strong>{title}</strong>{items.length?items.map(([k,v])=>
    <div className="usage-line" key={k}><span>{dictionary[k]??k}</span><b>{n(v)}</b></div>):<p>—</p>}</div>;
}
function Detail({tool:t,row:r}:{tool:Tool;row:Row}){
  const d=r.detail,c=d?.completion,flow=d?.conversion;
  const recommendation = r.state!=="ok" ? "Сначала проверьте доступность и полноту сбора. Оценивать спрос по этому периоду рано."
    : r.failures ? "Сравните причины остановок и повторные попытки. Проверьте данные и валидацию на проблемном этапе."
    : !r.results && t.dependencies.length ? "Проверьте, где ещё используются данные инструмента."
    : !r.results ? "Уточните, были ли подходящие задачи, и проверьте видимость команды."
    : "Сравните результат с предыдущим периодом и уточните у владельца, изменились ли рабочие задачи.";
  const audience=t.rights==="admin"?"Администраторы":t.targets.length?
    t.targets.map(k=>roles[k as keyof typeof roles]).join(", ")+" и администраторы":"Сотрудники с доступом к рабочему пространству";
  return <div className="usage-detail">
    <div className="usage-grid">
      <div><strong>Что считаем результатом</strong><p>{t.result}</p>
        <p>{t.proof} · {t.id} · версия {t.version}</p></div>
      <div><strong>Аудитория и процесс</strong><p>{audience}</p><p>{t.owner} · {t.frequency}{t.critical?" · Критичный процесс":""}</p></div>
      <div><strong>Зависимые процессы</strong><p>{t.dependencies.map(k=>byId.get(k)?.name).join(" · ")||"Не указаны"}</p></div>
    </div>
    {d&&<>
      <div className="usage-series"><strong>Результаты по дням</strong>
        <div className="usage-bars" role="group" aria-label="Динамика результатов">
          {d.timeline.map(a=><span key={a.day} aria-description={date(a.day)+" · "+n(a.value)}
            data-gap={a.value==null} style={{height:a.value==null?"100%":Math.max(2,100*a.value/Math.max(1,...d.timeline.map(x=>x.value??0)))+"%"}}/>)}
        </div>
        <div className="usage-line"><span>{date(d.timeline[0].day)}</span><span>Штриховка — нет данных</span><span>{date(d.timeline[d.timeline.length-1].day)}</span></div>
      </div>
      <div className="usage-grid">
        <div><strong>Прохождение этапов</strong>
          <p>Видели вход · {n(r.seen)}<br/>Посетители · {n(r.visitors)}<br/>Попытки · {n(r.attempts)}<br/>Результаты · {n(r.results)}</p>
          {d.firstPass!==null&&<p>Без повтора после ошибки · {ratio(d.firstPass,r.results)}</p>}
          {d.withoutNeed!==null&&<p>Без потребности · {n(d.withoutNeed)}</p>}
          {c&&<p>Завершено за 30 минут · {ratio(c.finished,c.expired)}<br/>В окне ожидания · {n(c.pending)}<br/>Исход неизвестен · {n(c.unknown)}</p>}
          {flow&&<p>За 7 дней → {byId.get(flow.next)?.name} · {ratio(flow.done,flow.eligible)}<br/>Срок наблюдения не истёк · {n(flow.waiting)}</p>}
        </div>
        <div><strong>Частота и скорость</strong><p>Дней с результатом на человека · {n(d.daysPerPerson)}<br/>
          Вернулись во второй половине периода · {ratio(d.returning,d.first)}<br/>
          Отмеченные повторы · {n(d.retries)}</p><p>Медиана загрузки · {time(d.median)}<br/>
          Ранее · {time(r.previousMedian)}<br/>90-й процентиль · {time(d.p90)}<br/>Замеров · {n(d.timed)}</p></div>
        <Breakdown title="Исходы" items={d.stages}/><Breakdown title="Причины остановки" items={d.reasons}/>
        <Breakdown title="Действия" items={d.actions}/><Breakdown title="Откуда пришли" items={d.sources}/>
        {d.markets.some(([k])=>k!=="unknown")&&<Breakdown title="Площадки" items={d.markets}/>}
      </div>
    </>}
    <p className="usage-tip">{recommendation}</p>
  </div>;
}
const sectionFilters = {all:"Все", popular:"Популярные", unused:"Без посещений", review:"К пересмотру"} as const;
type Group = keyof typeof sectionFilters;
const pageNames: Record<string,string> = {
  "proc.draft":"Сформировать заказ", "proc.handoff":"Карточка заказа закупа", "proc.reference":"Справочник закупа",
  "ved.accept":"Заказы ВЭД", "unit.tariffs":"Справочник аналитики · тарифы", "mp.sales":"Выгрузка продаж",
  "mp.repricer_interest":"Репрайсер", "admin.connections":"API", "admin.scheduler":"Ежедневные выгрузки",
};
function SectionFilters({data,group,select}:{data:Data;group:Group;select:(group:Group)=>void}) {
  const list=data.sections;
  const reliable=list.some(r=>r.valid);
  return <div className="usage-period usage-right" role="group" aria-label="Востребованность разделов">
    {(Object.keys(sectionFilters) as Group[]).map(key=>
      <button key={key} aria-pressed={group===key} onClick={()=>select(key)}>
        {sectionFilters[key]} · {key==="all"?list.length:reliable?list.filter(r=>r[key]).length:"—"}
      </button>)}
  </div>;
}
function SectionTable({data,group}:{data:Data;group:Group}) {
  const list=data.sections;
  const max=Math.max(1,...list.map(r=>r.visitors??0));
  const rows=list.filter(r=>group==="all"||r[group]);
  const reliable=list.some(r=>r.valid);
  const note=!data.enabled?"Включите сбор в настройках выше. Посещения появятся после первых переходов.":
    data.coverage!=="ok"?"Пока период неполный или идёт сверка, доступны только фактические показатели.":
    !reliable?"Для оценки нужна доступная аудитория и подтверждённые посещения.":
    group==="review"?"Вход видели хотя бы три сотрудника в каждом из двух периодов от 30 дней. До удаления уточните у владельца, нужна ли функция в сезон.":
    group==="unused"?"Сотрудники видели вход, но за период не открывали раздел и не выполняли в нём действий.":
    "Популярные разделы входят в тройку лидеров по числу посетителей. Минимум — три человека. При равенстве учитываем всех лидеров.";
  return <div className="usage-scroll" tabIndex={0} role="region" aria-label="Статистика по разделам">
      <p className="usage-note">{note}</p>
      <table className="usage-ranking" aria-label="Посещаемость разделов">
        <thead><tr>{["Раздел","Оценка","Посетители","Ранее","Открытия","Дней с визитами","Видели вход","Вывод"].map(v=><th key={v}>{v}</th>)}</tr></thead>
        <tbody>{rows.map(r=>{
          const t=byId.get(r.id)!;
          const label=r.review?"К пересмотру":r.popular?"Популярный":r.unused?"Без посещений":
            !r.valid?"Нет оценки":r.visitors?"Посещают":"Нет оценки";
          return <tr className="usage-row" key={r.id+r.market}>
            <td><b>{pageNames[t.id]??t.name}</b><small>{r.market?markets[r.market]:t.section}</small></td>
            <td><span className="usage-state" data-state={r.review?"review":r.popular?"ok":r.unused?"checking":""}>{label}</span></td>
            <td><div className="usage-meter"><span aria-hidden><i style={{width:(100*(r.visitors??0)/max)+"%"}}/></span><b>{n(r.visitors)}</b></div></td>
            <td>{n(r.previous)}</td><td>{n(r.views)}</td><td>{n(r.days)}</td><td>{n(r.seen)}</td>
            <td>{r.review?"Два периода без действий. Владелец — "+t.owner:r.reason}</td>
          </tr>;
        })}{!rows.length&&<tr><td colSpan={8}>{!reliable?"Нет данных для оценки.":group==="review"?"Кандидатов на пересмотр нет.":"Для выбранных условий разделов нет."}</td></tr>}</tbody>
      </table>
    </div>;
}
function collectionStatus(data: Data) {
  if(data.missingSchema)return ["Хранилище недоступно","Доступен только каталог"];
  if(!data.production)return ["Сбор заблокирован","Проверьте настройки сервера"];
  if(!data.enabled)return data.start?["Сбор остановлен","Запустить снова можно в настройках"]:
    ["Сбор ещё не запущен","Администратор может включить его после уведомления сотрудников"];
  return ["Сбор включён", "С "+date(data.start!)+(data.verified?" · Сверка выполнена":" · Ожидается сверка")+
    (data.coverage==="before"?" · Выбран период до запуска":data.coverage==="gap"?" · Период неполный":"")];
}
const actionLabels = { start: "Включить сбор", stop: "Остановить сбор", verify: "Подтвердить сверку" };
const confirmText={
  start:"Подтверждаю, что сотрудники уведомлены о цели и составе сбора, а права и источники данных сверены. Включить сбор?",
  stop:"Новые события перестанут приниматься. История сохраняется в пределах срока хранения.",
  verify:"Подтверждаю, что своды сверены с журналами и права проверены. Подтвердить сверку?",
};
const emptyFilters={section:"",role:"",market:"",entry:"",state:"",mode:""};
export default function UsageClient({today}:{today:string}){
  const ask = useConfirmAction();
  const [filters,setFilters]=useState({...emptyFilters,from:shift(today,-29),to:today});
  const [search,setSearch]=useState("");
  const [revision,refresh]=useState(0);
  const [data,setData]=useState<Data>();
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const [open,setOpen]=useState("");
  const [view,setView]=useState<"tools"|"sections"|"appearance">("tools");
  const [reset,setReset]=useState(false);
  const [notice,setNotice]=useState("");
  const [group,setGroup]=useState<Group>("all");
  const [pilot,setPilot]=useState(false);
  const [order,setOrder]=useState<"default"|"results"|"failures">("default");
  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    const timer=setTimeout(async()=>{
      setError("");setPending(true);
      try{
        const res=await fetch("/api/admin/usage?"+new URLSearchParams(filters),{signal,cache:"no-store"});
        const body=await res.json();
        if(!res.ok)throw Error(body.error);
        if(!signal.aborted)setData(body);
      }catch(e){if(!signal.aborted){setData(undefined);setError(e instanceof Error?e.message:"Ошибка загрузки");}}
      finally{if(!signal.aborted)setPending(false);}
    },120);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[revision,filters]);
  async function control(command:keyof typeof confirmText){
    if (!await ask(actionLabels[command], confirmText[command])) return;
    setPending(true);
    try{
      const res=await fetch("/api/admin/usage",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({command,confirmed:true})});
      if(!res.ok)throw Error((await res.json()).error);
      if(command!=="verify")setEnabled(command==="start");
      if(command==="start")setFilters({...emptyFilters,from:today,to:today});
      refresh(v=>v+1);
    }catch(e){setError(e instanceof Error?e.message:"Команда не выполнена");setPending(false);}
  }
  const p=data?.period, jobs=data?.scheduled;
  const [collection,explanation]=data?collectionStatus(data):[];
  const lastMonth=shift(today.slice(0,7)+"-01",-1);
  const rows=(data?.rows??[]).filter(row=>{
    const t=byId.get(row.id)!;
    return (!pilot||t.pilot)&&(t.name+" "+t.id).toLowerCase().includes(search.trim().toLowerCase());
  });
  if(order!=="default")rows.sort((a,b)=>(b[order]??-1)-(a[order]??-1));
  return <div className="usage" aria-busy={pending}>
    <div className="usage-panel usage-controls">
      <div className="usage-toolbar">
        <div className="usage-period">{[7,30,90].map(days=>
          <button key={days} aria-pressed={filters.from===shift(today,1-days)&&filters.to===today}
            onClick={()=>setFilters({...filters,from:shift(today,1-days),to:today})}>{days} дней</button>)}</div>
        <button onClick={()=>setFilters({...filters,from:lastMonth.slice(0,7)+"-01",to:lastMonth})}>Прошлый месяц</button>
        <DateField value={filters.from} aria-label="Начало периода" max={today} min={shift(today,-390)}
          onChange={e=>setFilters({...filters,from:e.target.value})}/>
        <DateField value={filters.to} aria-label="Конец периода" max={today} min={filters.from}
          onChange={e=>setFilters({...filters,to:e.target.value})}/>
        <span className="usage-muted">Красноярск{p?" · сравнение с "+date(p.previous)+" — "+date(p.until):""}</span>
        <button className="usage-right" disabled={pending} onClick={()=>refresh(v=>v+1)}>Обновить</button>
        {data?.local&&data.production&&<button disabled={pending||!data.start} onClick={()=>{setNotice("");setReset(true);}}>Сброс статистики</button>}
      </div>
      <div className="usage-toolbar">
        {(Object.keys(options) as (keyof typeof options)[]).map(k=>
          <select key={k} aria-label={options[k][0]} value={filters[k]} onChange={e=>setFilters({...filters,[k]:e.target.value})}>
            <option value="">{options[k][0]}</option>
            {Object.entries(options[k][1]).map(([key,value])=><option key={key} value={key}>{value}</option>)}
          </select>)}
        <button className="usage-right" onClick={()=>{setFilters({...emptyFilters,from:shift(today,-29),to:today});setSearch("");setPilot(false);setOrder("default");setGroup("all");}}>Сбросить фильтры</button>
        {notice&&<span role="status">{notice}</span>}
      </div>
    </div>
    {reset&&<UsageReset today={data?.today??today} close={()=>setReset(false)} done={count=>{
      setReset(false);setNotice(count?"Статистика удалена":"За этот период подходящих записей нет");refresh(v=>v+1);
    }}/>}
    {error&&<p role="alert" className="usage-panel usage-error">{error}</p>}
    {!error&&!data&&<p role="status" className="usage-panel">Загружаем статистику…</p>}
    {data&&<>
      <details className="usage-panel usage-config">
        <summary><b>{collection}</b><span>{explanation}</span>
          <span className="usage-right">Настройки и методика</span></summary>
        {data.missingSchema?<p>Для запуска подключите постоянное хранилище статистики из конфигурации ПАНДЫ.</p>:
          !data.production?<p>Сбор работает только в рабочей среде при отключённой блокировке PANDA_USAGE_DISABLED.</p>:
          !data.enabled?<p>Сбор запускает администратор. Сначала сообщите сотрудникам, что измеряется, и проверьте права доступа. После запуска откройте рабочие разделы и обновите отчёт. Посещения за прошлые даты восстановить нельзя.</p>:
          <p>Полученные события уже учитываются. Сравните результаты с журналами за те же даты, затем подтвердите сверку. Дней без сведений о правах за выбранный период — {n(data.missingDays)}.</p>}
        <p>«Разделы» показывает открытия страниц и уникальных посетителей. Адреса одного процесса объединены, площадки разделены. В «Инструментах» видны действия и результаты пилота. «Не подключён» означает, что пока не измеряется конечный результат.</p>
        <p>Пересмотр возможен без фильтров по ролям, режиму, входу и площадке. В двух проверенных периодах от 30 дней вход должны видеть хотя бы три человека в каждом при отсутствии посещений и других действий. Исключаем редкие и критичные функции, заглушки и связанные процессы. Решение остаётся за владельцем раздела.</p>
        <p>Считаем видимые входы, использование команд и подтверждённые результаты. Это помогает обнаружить задержки и недоступные функции. Сотрудники учитываются по псевдонимам. Тексты, содержимое чатов, поисковые фразы и файлы не собираются.</p>
        {data.local?<p>Отдельный журнал ПАНДЫ. Сброс удаляет события всех сотрудников в выбранной области и за выбранное время. Фильтры отчёта не влияют на удаление. Показываем результаты, подтверждённые приложением, без восстановления из первичных журналов.</p>:data.start&&<p>Используется ранее запущенный сбор в базе. Выборочный сброс доступен только для отдельного журнала ПАНДЫ.</p>}
        <p>Первичные события хранятся 90 дней, дневные итоги по псевдонимам — 13 месяцев. Малые группы в срезах скрываются. Прочерк означает отсутствие надёжного замера. Сравнение доступно при двух полностью измеренных периодах. Для графиков учитываются 5 секунд видимости или взаимодействие. Время загрузки измеряется отдельно.</p>
        <p>{data.local?"Проверка доступа":"Сверка с журналами"} · {data.checked?new Date(data.checked).toLocaleString("ru-RU",{timeZone:"Asia/Krasnoyarsk"}):"—"}
          {data.issues.length>0&&" · Проверьте источники "+data.issues.map(id=>byId.get(id)?.name).join(", ")}</p>
        <div className="usage-toolbar">
          {!data.production?null:data.enabled?<>{!data.verified&&
            <button disabled={pending||!data.checked||!!data.issues.length} onClick={()=>control("verify")}>Подтвердить сверку</button>}
            <button disabled={pending} onClick={()=>control("stop")}>Остановить сбор</button></>:
            <button disabled={pending} onClick={()=>control("start")}>Включить сбор после уведомления сотрудников</button>}
        </div>
      </details>
      <section className="usage-panel usage-results">
        <div className="usage-toolbar">
          <div className="usage-period" role="group" aria-label="Отчёт">
            <button aria-pressed={view==="tools"} onClick={()=>setView("tools")}>Инструменты · {rows.length}</button>
            <button aria-pressed={view==="sections"} onClick={()=>setView("sections")}>Разделы · {data.sections.length}</button>
            <button aria-pressed={view==="appearance"} onClick={()=>setView("appearance")}>Оформление</button>
          </div>
          {view==="appearance"?null:view==="sections"?<SectionFilters data={data} group={group} select={setGroup}/>:<>
          <input type="search" value={search} className="workspace-search-field" aria-label="Найти инструмент" placeholder="Название или код" onChange={e=>setSearch(e.target.value)}/>
          <button aria-pressed={pilot} onClick={()=>setPilot(!pilot)}>Только пилот</button>
          <select className="usage-right" aria-label="Сортировка" value={order} onChange={e=>setOrder(e.target.value as typeof order)}>
            <option value="default">По разделам</option><option value="results">По результатам</option><option value="failures">По ошибкам</option>
          </select>
          </>}
        </div>
        {view==="appearance"?<div className="usage-scroll usage-appearance">
          <p>Для каждого сотрудника учитываем последнюю палитру и последний фон открытой переписки за выбранный период. Повторные открытия не увеличивают число сотрудников.</p>
          <div className="usage-grid">
            <Breakdown title="Палитра сайта" items={data.appearance?.palettes??[]}/>
            <Breakdown title="Фон переписки" items={data.appearance?.wallpapers??[]}/>
          </div>
          <p>Прочерк означает, что по текущим фильтрам нет доступных данных. Тексты и собеседники не записываются.</p>
        </div>:view==="sections"?<SectionTable data={data} group={group}/>:
        <div className="usage-scroll" tabIndex={0} role="region" aria-label="Список инструментов"><table aria-label="Инструменты">
          <thead><tr>{["Инструмент","Сбор","Доступ","Активны","Видели вход","Посетители","Охват","Попытки","Результаты","Ранее","Ошибки","Пусто"].map(v=><th key={v}>{v}</th>)}</tr></thead>
          <tbody>{rows.map(r=>{
            const t=byId.get(r.id)!,expanded=open===r.id;
            return <Fragment key={t.id}>
              <tr className="usage-row" aria-selected={expanded} onClick={()=>setOpen(expanded?"":r.id)}>
                <td><button aria-expanded={expanded}><span aria-hidden>{expanded?"▾":"▸"}</span>{t.name}</button>
                  <small>{t.section}{t.state!=="live"?" · "+availability[t.state]:""}</small></td>
                <td><span className="usage-state" data-state={r.state}>{status[r.state]}</span></td>
                <td>{n(r.audience)}</td><td>{n(r.active)}</td><td>{n(r.seen)}</td><td>{n(r.visitors)}</td>
                <td>{ratio(r.people,r.audience)}</td><td>{n(r.attempts)}</td><td><b>{n(r.results)}</b></td><td>{n(r.previous)}</td>
                <td className={r.failures?"usage-error":""}>{n(r.failures)}</td><td>{n(r.empty)}</td>
              </tr>
              {expanded&&<tr><td className="usage-expanded" colSpan={12}><Detail tool={t} row={r}/></td></tr>}
            </Fragment>;
          })}{!rows.length&&<tr><td colSpan={12}>Для этих фильтров нет инструментов.</td></tr>}</tbody>
        </table></div>}
      </section>
      <details className="usage-panel usage-config usage-auto">
        <summary><b>Надёжность планировщика</b><span>Отдельно от сотрудников · только период и площадка</span></summary>
        {jobs?<div className="usage-toolbar"><b>Этапов {n(jobs.runs)}</b><span>Завершено {n(jobs.done)}</span><span>С ошибками {n(jobs.failed)}</span>
          <span>Технических попыток {n(jobs.attempts)}</span></div>:<p>За период нет подтверждённых сведений из журнала очереди.</p>}
      </details>
    </>}
  </div>;
}
