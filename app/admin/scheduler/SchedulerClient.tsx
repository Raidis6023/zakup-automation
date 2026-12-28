"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import type {ReactNode} from "react";
import Link from "next/link";
import YandexHistory from "./YandexHistory";
import { track } from "@/lib/usage/client";
import {commandAcknowledgement,schedulerControls,stageWait} from "./model.mjs";

type Warning={reports:number;report_day:string|null;offer_id:string|null;row:number|null;kind?:"WB_ADVERTISING_PARTIAL"|"OZON_ADVERTISING_PARTIAL";daily_coverage?:"full"|"billing_verified"|"cpc_verified";cpc_rows?:number;progress_day?:string|null;campaigns_total?:number|null;campaigns_confirmed?:number|null;campaigns_pending?:number|null;campaigns_failed?:number|null;report_id?:string|null;report_from?:string|null;report_to?:string|null;report_wait_minutes?:number|null;billed_campaigns?:number|null;billed_confirmed?:number|null;pending_campaigns?:number|null};
type Evidence={at:string;day:string;source:string;warning:Warning|null};
type AdHealth=Awaited<ReturnType<typeof import("../../api/admin/scheduler/advertising").advertisingHealth>>;
type Stage={adProgressAt?:string|null;adObservedAt?:string|null;lane?:string|null;isolated?:boolean;deferred?:boolean;warning:Warning|null;route:string;label:string;state:string;lastState:string;detail:string;updatedAt:string|null;retryAt:string|null;attempts:number|null;canQueue:boolean;canRetry:boolean;queued:boolean;confirmed:Evidence|null};
type Group={id:string;label:string;isolated:boolean;stages:Stage[]};
type Coverage={reasons?:Record<string,string>;route:string;label:string;from:string;to:string;expected:number;available:boolean;present:number|null;missing:string[]};
type ControlCommand="start_all"|"pause"|"resume";
type Control={protocol:number;paused:boolean;lastCommandId:string|null;lastCommandAction:string|null;lastCommandAppliedAt:string|null;checkedAt:string|null;available:boolean};
type Snapshot={advertising?:AdHealth|null;engineVersion?:number;quarantinedLanes?:string[];isolatedRoutes?:string[];ok:true;day:string;targetDay:string;reportDay:string|null;reportTargetDay:string|null;checkedAt:string|null;online:boolean;currentReport:boolean;blocked:boolean;quarantined:string[];queueWindowOpen:boolean;queueAccepting:boolean;queueAvailable:boolean;auditAvailable:boolean;journalCode:string;journalConfigured:boolean;control:Control|null;controlReady:boolean;paused:boolean;pendingControl:{id:string;action:ControlCommand;requestedAt:string}|null;capabilities:{pause:boolean;resume:boolean;start:boolean;containerStart:boolean};groups:Group[];coverage:Coverage[]|null};
type Command=ControlCommand|"start_market"|"start_stage"|"retry_failed"|"retry";
type Glyph="play"|"pause"|"retry"|"diagnostics"|"check";
const endpoint="/api/admin/scheduler";
const labels:Record<string,string>={complete:"Завершено",running:"Выполняется",waiting:"Ожидает следующей попытки",failed:"Ошибка",pending:"В очереди",unknown:"Нет данных"};
const commandLabels:Record<string,string>={start_all:"Запустить планировщик",pause:"Приостановить очередь",resume:"Продолжить очередь"};
const causes:Record<string,string>={
  fresh:"Свежий журнал текущего цикла получен.",
  missing:"Файл журнала не найден в веб-контейнере. Возможны остановка планировщика или отсутствие подключённого тома.",
  permission:"Веб-контейнер не имеет прав чтения журнала.",
  unreadable:"Не удалось прочитать файл журнала.",
  invalid:"Журнал не соответствует ожидаемому формату.",
  incomplete:"В журнале отсутствуют корректные сведения обо всех 13 этапах.",
  stale:"Журнал устарел: связь не подтверждена более 7 минут.",
  old_cycle:"Журнал относится к предыдущему циклу. Состояние текущего цикла не подтверждено.",
  clock:"Время последней связи находится в будущем. Необходимо проверить часы сервера."
};
const time=(v:string|null)=>v?new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Krasnoyarsk",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(new Date(v)):"—";
const day=(v:string|null)=>v?v.split("-").reverse().join("."):"—";
function warningText(warning:Warning,target?:string){
  if(warning.kind==="OZON_ADVERTISING_PARTIAL"){
    const counts=warning.campaigns_total!=null&&warning.campaigns_total>0
      ?"; задания за "+day(warning.progress_day??null)+": "+warning.campaigns_confirmed+"/"+warning.campaigns_total+", осталось "+warning.campaigns_pending+(warning.campaigns_failed? " (с ошибкой "+warning.campaigns_failed+")":"")
      :"; список исторических кампаний "+(warning.campaigns_total===0?"ещё не сформирован":"не подтверждён");
    const report=warning.report_id?"; UUID "+warning.report_id+" ("+day(warning.report_from??null)+(warning.report_from!==warning.report_to?"–"+day(warning.report_to??null):"")+")"+(warning.report_wait_minutes!=null?", ожидание "+warning.report_wait_minutes+" мин.":""):"";
    return "CPC за "+day(warning.report_day)+" подтверждён ("+warning.cpc_rows+" строк); неполное покрытие истории — "+warning.reports+" дн."+counts+report+". Финансовую сверку смотрите в диагностике Ozon.";
  }
  if(warning.kind==="WB_ADVERTISING_PARTIAL"){
    const billing=warning.daily_coverage==="billing_verified"?"Списания за "+day(warning.report_day)+": кампании "+warning.billed_confirmed+"/"+warning.billed_campaigns+"; ":"Статистика за "+day(warning.report_day)+" подтверждена; ";
    return billing+"неполное покрытие рекламы — "+warning.reports+" дн."+(warning.pending_campaigns!=null?"; ожидают сверки "+warning.pending_campaigns+" кампаний":"")+". Фоновая сверка; распределение расходов ожидает полного покрытия.";
  }
  const sample=[warning.report_day&&day(warning.report_day),warning.offer_id&&"SKU «"+warning.offer_id+"»",warning.row&&"строка "+warning.row].filter(Boolean).join(" · ");
  const prefix=target&&warning.report_day?(target===warning.report_day?"Есть пропуск за отчётный день. ":"Предупреждения по истории. "):"";
  return prefix+"Отчётов с пропущенным расходом — "+warning.reports+(sample?" · "+sample:"");
}
function waitingText(reason:ReturnType<typeof stageWait>){
  if(!reason)return "";
  if(reason.kind==="interval")return "Следующая попытка — не раньше "+time(reason.at??null);
  const text:Record<string,string>={offline:"Ожидает восстановления связи",blocked:"Ожидает сверки предыдущей операции",isolated:"Ожидает сверки предыдущего запроса своей очереди",paused:"Ожидает продолжения очереди",control:"Ожидает связи с каналом команд",busy:"Ожидает завершения связанного этапа",closed:"Приём заданий закрыт до 04:05",window:"Ожидает разрешённого окна маркетплейса",schedule:"Ожидает планового времени и свободного обработчика",queue:"Ожидает свободного обработчика"};
  return text[reason.kind]??"";
}
function GlyphIcon({kind}:{kind:Glyph}){
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind==="play"&&<path d="M7 4.5 19 12 7 19.5Z"/>}
    {kind==="pause"&&<path d="M8 5v14M16 5v14"/>}
    {kind==="retry"&&<><path d="M20 5v6h-6M4 19v-6h6"/><path d="M4.6 9a8 8 0 0 1 13.2-3L20 11M4 13l2.2 5A8 8 0 0 0 19.4 15"/></>}
    {kind==="diagnostics"&&<path d="M2 12h5l3-7 4 14 3-7h5"/>}
    {kind==="check"&&<path d="m5 12 4 4L19 6"/>}
  </svg>;
}
function Action({children,icon,primary=false,compact=false,disabled=false,title,onClick,expanded}:{children:ReactNode;icon:Glyph;primary?:boolean;compact?:boolean;disabled?:boolean;title?:string;onClick?:()=>void;expanded?:boolean}){
  return <button type="button" className={"scheduler-control"+(primary?" scheduler-control--primary":"")+(compact?" scheduler-control--compact":"")}
    disabled={disabled} aria-description={title} aria-expanded={expanded} onClick={onClick}><GlyphIcon kind={icon}/><span>{children}</span></button>;
}
type SelectionPreview=Awaited<ReturnType<typeof import("../../api/agents/ozon-finance-ads/worker").previewOzonSelection>>;
function OzonMoneyCheck(){
 const [pending,setPending]=useState(false);
 const [message,setMessage]=useState("");
 async function run(){
  setPending(true);
  try{
   const res=await fetch(endpoint+"?ozonMoney=1",{cache:"no-store"});
   const {money:m}=await res.json();
   if(!res.ok||!m)throw Error();
   setMessage(day(m.day)+" · "+(m.provisional?
    "По товарному отчёту предварительно отобрано "+m.selected+". Ожидается сводка расходов для окончательной сверки.":m.selected?
    "Утренний отбор — "+m.selected+". По отчёту расходов — "+m.paid+", дополнительно по товарному отчёту — "+m.extra+".":
    "Отбор не подтверждён. Нужен повторный запрос. Строк расходов — "+m.expenseRows+", товарных кампаний — "+(m.productRows??"—")+", без подтверждения — "+m.unknown+"."));
  }catch{setMessage("Не удалось получить сводные отчёты Ozon.");}
  finally{setPending(false);}
 }
 return <div aria-live="polite">
  <button type="button" disabled={pending} onClick={()=>void run()}>{pending?"Идёт проверка…":"Проверить утренний отбор"}</button>
  <p>{message||"В утреннюю выгрузку попадают кампании с расходами или продажами больше нуля."}</p>
 </div>;
}
function OzonSelection(){
 const [confirming,setConfirming]=useState(false);
 const [notice,setNotice]=useState("");
 async function rebuild(){
  if(status==="busy"||!result?.fingerprint)return;
  setStatus("busy");setConfirming(false);setNotice("");
  try{
   const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action:"ozon_expense_rebuild",day:result.day,fingerprint:result.fingerprint})});
   const data=await res.json();
   setNotice(res.ok&&data.ok?
    day(result.day)+" · В отчёте расходов "+data.selected+". Добавлено "+data.added+", снято с очереди "+data.removed+
    ". Готово "+data.completed+" из "+data.total+".":data.error||"Не удалось подтвердить пересборку.");
  }catch{setNotice("Проверьте состояние очереди перед повтором.");}
  finally{setResult(null);setStatus("idle");}
 }
 const [result,setResult]=useState<SelectionPreview|null>(null);
 const [status,setStatus]=useState<"idle"|"busy"|"error">("idle");
 async function check(){
  if(status==="busy")return;
  setStatus("busy");setResult(null);setNotice("");setConfirming(false);
  try{
   const res=await fetch(endpoint+"?ozonSelection=1",{cache:"no-store"});
   const payload=await res.json();
   if(!res.ok||!payload.ok||!payload.selection)throw Error();
   setResult(payload.selection);setStatus("idle");
  }catch{setStatus("error");}
 }
 return <section aria-label="Отбор кампаний Ozon">
  <div className="scheduler-group-head"><h3>Ozon · отбор за вчера</h3>
   <button type="button" disabled={status==="busy"} onClick={()=>void check()}>{status==="busy"?"Проверяем…":"Проверить отбор Ozon"}</button></div>
  <div aria-live="polite">
   <OzonMoneyCheck/>
   {notice&&<p>{notice}</p>}
   {status==="idle"&&!result&&!notice&&<p>Запрашивает сводный отчёт Ozon без изменения очереди.</p>}
   {status==="error"&&<p>Не удалось проверить отчёт Ozon. Очередь не изменена.</p>}
   {result&&<>
    <p>{day(result.day)} · {result.selected===null?"Нужен повторный запрос расходов. Массовая очередь не создаётся.":<>Для ручной пересборки — {result.selected} кампаний. Источник — {result.expense?"отчёт расходов":"товарный отчёт"}.</>} В текущей очереди ничего не изменено.</p>
    <p>Товарный отчёт — {result.total}. Есть активность — {result.active}. Все показатели нулевые — {result.zero}. Требуют проверки — {result.unknown}.</p>
    {result.skipped!==null&&<p>Исключено из отбора — {result.skipped}. {result.expense===null?"Отчёт расходов недоступен.":"В отчёте расходов нет идентификаторов кампаний."}</p>}
    {result.missing&&<p>В части строк отсутствуют или не распознаны показатели — {result.missing}.</p>}
    {result.dateConflict&&<p>Есть строки с несовпадающей датой.</p>}
    {result.fingerprint&&!result.dateConflict&&status!=="busy"&&(confirming?<div>
     <p>Пересобрать очередь за {day(result.day)} по расходам Ozon? Готовые данные, запрошенные отчёты, задачи с ошибками и кампании с данными по артикулам сохранятся. Остальные незапущенные задачи вне отчёта будут сняты.</p>
     <button type="button" onClick={()=>void rebuild()}>Подтвердить пересборку</button>{" "}
     <button type="button" onClick={()=>setConfirming(false)}>Отмена</button>
    </div>:<button type="button" onClick={()=>setConfirming(true)}>Пересобрать очередь по расходам</button>)}
   </>}
  </div>
 </section>;
}
function AdvertisingHealth({value}:{value:AdHealth}){
 const {ozon,wildberries,yandex}=value;
 return <>
  <h3>Сверка рекламы · {day(value.day)}</h3>
  <p>Ozon · {ozon?<>источник — {ozon.source} · в очереди {ozon.selected??"—"} · расходы {ozon.expense??"—"} · товарные кампании {ozon.product??"—"} · просмотрено в каталоге {ozon.scanned??"—"}</>:"нет записи об отборе за этот день"}</p>
  <details><summary>Wildberries · сверка списаний за 28 дней</summary>
   {wildberries?.length?<div className="scheduler-table-scroll"><table><thead><tr>
   {["Дата","Кампании","Реестр","Строк принято","Отклонено","Приоритет","Фон","Последний пакет","Ожидают сверки"].map(k=><th key={k}>{k}</th>)}
   </tr></thead><tbody>{wildberries.map(w=><tr key={w.day}>
    <td>{day(w.day)}</td><td>{w.confirmed??"—"} / {w.total??"—"}</td>
    <td>{w.ledger}{w.http?" · HTTP "+w.http:""}{!w.fresh&&w.ledger==="проверен"?" · сохранён ранее":""}</td>
    <td>{w.accepted??"—"} / {w.received??"—"}</td><td>{w.rejected??"—"}</td><td>{w.pending??"—"}</td><td>{w.background??"—"}</td>
    <td>{w.batch?<>{w.batch.version} · {w.batch.confirmed} из {w.batch.requested}<small>{w.batch.status}</small></>:"—"}</td>
    <td>{w.complete?"Подтверждено":w.outstanding.length?<details>
     <summary>{w.outstanding.length} камп. · показать ID</summary>
     <div style={{maxWidth:260,maxHeight:140,overflow:"auto",whiteSpace:"normal",overflowWrap:"anywhere"}}>{w.outstanding.join(", ")}</div>
     {!!w.probes?.length&&<details><summary>Проверка за период · {w.probes.length}</summary>
      <div style={{maxWidth:320,maxHeight:200,overflow:"auto"}}>{w.probes.map(p=><p key={p.id}>
       <strong>{p.id}</strong> · {p.reason}
       <small>fullstats {p.version} · {p.solo?"один ID":"группа"}{p.http?" · HTTP "+p.http:""}{p.days!==null?" · дней в ответе "+p.days:""}</small>
       <small>{day(p.from)} – {day(p.to)}</small>
      </p>)}</div>
     </details>}
    </details>:"Сверка дня"}{w.excluded>0&&<small>Вне периода — {w.excluded}</small>}
    {!!w.sparse?.length&&<details><summary>Без строк в двух отчётах WB · {w.sparse.length}</summary>
     <small>Сверены день, период и контрольные кампании. Списаний за день нет.</small>
     <small>{w.sparse.join(", ")}</small></details>}{w.conflict&&<small>Расход по артикулам требует сверки</small>}</td>
   </tr>)}</tbody></table></div>:<p>Нет доступных дневных записей</p>}
   <p>Здесь показаны отдельные дневные проверки. Полное покрытие статистики проверяется ниже.</p>
  </details>
  <details open={Boolean(yandex?.length)}><summary>Яндекс Маркет · пропуски расходов по показам</summary>
   {yandex?.length?<div className="scheduler-table-scroll"><table><thead><tr><th>Период</th><th>Дата</th><th>Артикул</th><th>Строка</th><th>Перепроверка</th></tr></thead>
    <tbody>{yandex.map((y,i)=><tr key={i}><td>{y.day===value.day?"За вчера":"История"}</td><td>{day(y.day)}</td><td>{y.offer}</td><td>{y.row}</td><td>{y.state}</td></tr>)}</tbody></table></div>
   :<p>{yandex?"Сохранённых предупреждений нет":"Не удалось прочитать предупреждения"}</p>}
  </details>
 </>;
}
export default function SchedulerClient(){
  const [adHealth,setAdHealth]=useState<AdHealth|null>(null);
  const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState<string|null>(null),[refreshing,setRefreshing]=useState(false);
  const [diagnostics,setDiagnostics]=useState(false),[coverage,setCoverage]=useState<Coverage[]|null>(null),[diagnosticBusy,setDiagnosticBusy]=useState(false),[diagnosticError,setDiagnosticError]=useState("");
  const [submittedControl,setSubmittedControl]=useState<{id:string;action:ControlCommand}|null>(null);
  const latest=useRef(0),commandLock=useRef(false);
  const acknowledgement=submittedControl?commandAcknowledgement(submittedControl.id,data?.control):null;
  const awaitingControl=!!data?.pendingControl||!!submittedControl&&acknowledgement==="pending";
  const controls=schedulerControls(data,{busy:!!busy,failed:!!error,awaiting:awaitingControl});
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const seq=++latest.current;
    try{
      const res=await fetch(endpoint,{cache:"no-store",signal});
      const payload=await res.json();
      if(!res.ok||payload.ok!==true)throw Error();
      if(!signal?.aborted&&seq===latest.current){setData(payload);setError("");}
    }catch{if(!signal?.aborted&&seq===latest.current)setError("Не удалось получить актуальное состояние планировщика.");}
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{
      await refresh(controller.signal);
      if(!controller.signal.aborted)timer=setTimeout(()=>void poll(),awaitingControl?2000:15000);
    };
    void poll();
    return ()=>{clearTimeout(timer);controller.abort();};
  },[refresh,awaitingControl]);
  async function diagnose(){
    if(diagnosticBusy)return;
    setDiagnostics(true);setDiagnosticBusy(true);setDiagnosticError("");
    try{
      const res=await fetch(endpoint+"?diagnostics=1",{cache:"no-store"});
      const payload=await res.json() as Snapshot;
      if(!res.ok||payload.ok!==true)throw Error();
      // The regular heartbeat poll owns the live snapshot. Diagnostic evidence
      // is displayed independently and labelled with its requested period.
      setCoverage(payload.coverage);setAdHealth(payload.advertising??null);
      track("admin.scheduler","diagnose");
      await refresh();
    }catch{track("admin.scheduler","diagnose","error",{reason:"data"});setDiagnosticError("Не удалось проверить покрытие данных.");}finally{setDiagnosticBusy(false);}
  }
  async function command(action:Command,selector=""){
    if(!data||commandLock.current||
      (action==="pause"?!controls.pause:action==="resume"?!controls.resume:action==="start_all"?!controls.start:!controls.queue))return;
    commandLock.current=true;setBusy(action+selector);setMessage("");setSubmittedControl(null);
    try{
      const res=await fetch(endpoint,{method:"POST",signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,targetDay:data.targetDay,...(action==="start_market"?{marketplace:selector}:selector?{route:selector}:{})})});
      const body=await res.json();
      if(res.ok&&body.ok){
        setMessage(body.message||"Команда сохранена. Ожидаем подтверждения планировщика.");
        if(["start_all","pause","resume"].includes(action)&&/^\d{1,20}$/.test(String(body.controlCommandId??"")))
          setSubmittedControl({id:String(body.controlCommandId),action:action as ControlCommand});
      }else setMessage(body.error||"Команда не поставлена в очередь.");
      await refresh();
    }catch{setMessage("Ответ на команду не получен. Проверьте очередь перед повтором.");await refresh();}
    finally{commandLock.current=false;setBusy(null);}
  }
  const stages=data?.groups.flatMap(g=>g.stages)??[];
  const known=stages.filter(s=>s.state!=="unknown").length;
  const completed=stages.filter(s=>s.state==="complete").length,failed=stages.filter(s=>s.state==="failed").length;
  const runningStages=stages.filter(stage=>stage.state==="running"),running=runningStages[0];
  const warnings=stages.filter(stage=>stage.warning && data?.currentReport);
  const queueDisabled=!controls.queue;
  const controlReason=!data?.online?"Нет актуальной связи с планировщиком.":!data.controlReady?"Обновлённый планировщик ещё не подтвердил готовность управления.":!data.queueAvailable?"Не удалось подтвердить состояние команд в БД.":awaitingControl?"Ожидаем подтверждения предыдущей команды.":"Команда будет сохранена и применена планировщиком.";
  const queueReason=!data?.controlReady||!data?.queueAvailable||awaitingControl?controlReason:data.blocked?"Требуется сверка предыдущей операции.":!data.queueAccepting?"Приём заданий — с 04:05 до 23:50 (Красноярск).":data.paused?"Задание будет сохранено; выполнение начнётся после продолжения очереди.":"Планировщик выполнит незавершённые этапы по расписанию с учётом лимитов.";
  const queueState=!data?.online||error?"Нет актуальной связи":!data.controlReady?"Ожидает обновления":data.blocked?"Требует сверки":data.paused?"Приостановлена":!data.control?.available?"Ожидает канала команд":running?"Выполняется":"Работает по расписанию";
  const commandMessage=submittedControl?
    acknowledgement==="applied"?"Команда «"+commandLabels[submittedControl.action]+"» подтверждена планировщиком: "+time(data?.control?.lastCommandAppliedAt??null)+".":
    acknowledgement==="superseded"?"После вашей команды планировщик применил более новую. Текущее состояние очереди показано выше.":
    "Команда «"+commandLabels[submittedControl.action]+"» сохранена. Ожидаем подтверждения планировщика.":message;
  return <section className="scheduler-root">
    <div className="scheduler-toolbar"><div><strong>{data?"Данные за "+day(data.targetDay):"Состояние загрузки"}</strong><p>Последняя связь: {time(data?.checkedAt??null)} (Красноярск)</p></div><div className="scheduler-actions"><Link href="/admin/logs">История логов</Link><button type="button" disabled={refreshing} onClick={async()=>{setRefreshing(true);try{await refresh()}finally{setRefreshing(false)}}}>{refreshing?"Обновление…":"Обновить состояние"}</button></div></div>
    {error&&<div className="scheduler-alert" role="alert">{error} Последние полученные данные могут быть устаревшими.</div>}
    {!data&&!error&&<p role="status">Загрузка состояния…</p>}
    {data&&<>
      <div className="scheduler-summary">
        <div><span>Завершено</span><strong>{known?completed+" / "+stages.length:"— / "+stages.length}</strong></div>
        <div><span>Ошибки</span><strong>{known?failed:"—"}</strong></div>
        <div><span>Остальные этапы</span><strong>{known?stages.length-completed-failed:stages.length}</strong></div>
        <div><span>Связь</span><strong className="scheduler-connection">{data.online&&!error?"Есть":"Нет актуальной связи"}</strong></div>
      </div>
      <div className="scheduler-command-bar" role="group" aria-label="Управление планировщиком">
        <Action primary icon="play" disabled={!controls.start} title={controls.start?"Продолжить очередь и запустить доступные незавершённые этапы через планировщик.":queueReason} onClick={()=>void command("start_all")}>Запустить планировщик</Action>
        <Action icon="pause" disabled={!controls.pause} title={controls.pause?"Текущий этап завершится; новые этапы не будут запускаться.":data.controlReady&&data.paused&&!awaitingControl?"Очередь уже приостановлена.":controlReason} onClick={()=>void command("pause")}>Приостановить очередь</Action>
        <Action icon="play" disabled={!controls.resume} title={controls.resume?"Продолжить очередь с сохранением лимитов и проверок безопасности.":data.controlReady&&!data.paused&&!awaitingControl?"Очередь уже включена.":controlReason} onClick={()=>void command("resume")}>Продолжить очередь</Action>
        <Action icon="retry" disabled={!controls.retry} title={queueReason} onClick={()=>void command("retry_failed")}>Повторить неуспешные</Action>
        <Action icon="diagnostics" disabled={diagnosticBusy} expanded={diagnostics} title="Проверить журнал и покрытие данных в базе" onClick={()=>diagnostics?setDiagnostics(false):void diagnose()}>{diagnosticBusy?"Проверяем…":"Диагностика"}</Action>
      </div>
      <div className={"scheduler-queue-state"+(data.paused?" scheduler-queue-state--paused":"")} role="status">
        <strong><i/>Очередь: {queueState}</strong>
        {!data.online||error||!data.controlReady?<span>Текущее состояние очереди требует подтверждения.</span>:
          data.paused&&running?<span>Завершаются {runningStages.length} активных этапов. Новые этапы не запускаются.</span>:
          data.paused?<span>Продолжите очередь или нажмите «Запустить планировщик».</span>:
          data.engineVersion===8?<span>Активных очередей: {runningStages.length} из 6. Основные данные и реклама обрабатываются отдельно.</span>:running?<span>Текущий этап: {running.label}</span>:<span>Этапы выполняются последовательно.</span>}
      </div>
      {!data.online&&<div className="scheduler-alert" role="alert">{causes[data.journalCode]??"Нет актуального журнала."} Запуск недоступен до восстановления связи.</div>}
      {data.online&&!data.controlReady&&<div className="scheduler-alert" role="alert">Планировщик ещё не подтвердил поддержку команд. После развёртывания обновлённого сервиса кнопки станут доступны автоматически.</div>}
      {data.blocked&&<div className="scheduler-alert" role="alert">Очередь остановлена: предыдущий запрос не подтверждён. Повтор недоступен до сверки.</div>}
      {!data.queueAvailable&&<div className="scheduler-alert">Не удалось подтвердить состояние очереди в БД. Команды заблокированы.</div>}
      {data.controlReady&&!data.control?.available&&<div className="scheduler-note">Планировщик временно не получает команды. Сохранённые команды будут применены после восстановления связи; новые этапы пока не запускаются.</div>}
      {data.online&&!data.queueAccepting&&<div className="scheduler-note">Приём заданий текущего цикла закрыт. Новый цикл начинается в 04:05 по Красноярску; пауза и продолжение очереди доступны круглосуточно.</div>}
      {data.online&&data.queueAccepting&&!data.queueWindowOpen&&<div className="scheduler-note">Команды принимаются. Утренние задания стартуют по расписанию своего маркетплейса. В v8 независимые очереди не ждут окончания других площадок.</div>}
      {data.reportTargetDay&&!data.currentReport&&<div className="scheduler-note">Последний доступный журнал относится к данным за {day(data.reportTargetDay)}. Его результаты не считаются результатами текущего цикла.</div>}
      {data.currentReport&&!data.online&&<div className="scheduler-note">Ниже отображено последнее известное состояние текущего цикла. Оно может быть устаревшим.</div>}
      <p className="scheduler-command-caption">Запуск всего планировщика продолжает очередь и добавляет незавершённые этапы. Запуск маркетплейса или этапа сохраняет задание; пауза остаётся до команды продолжения. Выполнение учитывает расписание и лимиты.</p>
      {commandMessage&&<div className="scheduler-note" role="status">{commandMessage}</div>}
      {!submittedControl&&data.pendingControl&&<div className="scheduler-note" role="status">Команда «{commandLabels[data.pendingControl.action]??data.pendingControl.action}» сохранена {time(data.pendingControl.requestedAt)}. Ожидаем подтверждения планировщика.</div>}
      {diagnostics&&<section className="scheduler-diagnostics" aria-label="Диагностика планировщика">
        <div className="scheduler-group-head"><h2>Диагностика</h2><button type="button" disabled={diagnosticBusy} onClick={()=>void diagnose()}>Проверить повторно</button></div>
        <dl><dt>Журнал</dt><dd>{causes[data.journalCode]??"Неизвестное состояние"}</dd>
          <dt>Настройка пути</dt><dd>{data.journalConfigured?"Переменная журнала задана":"Используется резервный путь"}</dd>
          <dt>Дата последнего журнала</dt><dd>{day(data.reportTargetDay)}</dd>
          <dt>Очередь в БД</dt><dd>{data.queueAvailable?"Доступна":"Не подтверждена"}</dd>
          <dt>Аудит завершений</dt><dd>{data.auditAvailable?"Доступен":"Не подтверждён"}</dd>
          <dt>Управление очередью</dt><dd>{data.controlReady?"Поддерживается":"Готовность обновлённого планировщика не подтверждена"}</dd>
          <dt>Последнее чтение команд</dt><dd>{time(data.control?.checkedAt??null)} · {data.control?.available?"Связь есть":"Связь не подтверждена"}</dd>
          <dt>Последняя применённая команда</dt><dd>{data.control?.lastCommandId?<>{commandLabels[data.control.lastCommandAction??""]??"Команда"} · № {data.control.lastCommandId} · {time(data.control.lastCommandAppliedAt)}</>:"Нет подтверждённых команд"}</dd>
          <dt>Сервис планировщика</dt><dd>Кнопки управляют очередью работающего сервиса. При отсутствии связи проверьте состояние panda-scheduler на сервере и подключение журнала.</dd>
        </dl>
        {warnings.length>0&&<><h3>Предупреждения по данным</h3>
          {warnings.map(stage=><p key={stage.route}>{warningText(stage.warning!,data.targetDay)}</p>)}</>}
        <OzonSelection/>
        <OzonRecovery key={data.targetDay} to={data.targetDay}/>
        {adHealth&&<AdvertisingHealth value={adHealth}/>}
        <h3>Фактическое покрытие данных</h3><p className="scheduler-muted">Проверяются сохранённые отметки покрытия. Это не заменяет подтверждение всех операций этапа. Отсутствие записи не означает нулевые продажи.</p>
        {diagnosticBusy&&<p role="status">Читаем сведения из БД…</p>}
        {diagnosticError&&<p role="alert">{diagnosticError}</p>}
        {coverage&&<div className="scheduler-table-scroll"><table><thead><tr><th>Источник</th><th>Период</th><th>Покрытие</th><th>Неподтверждённые даты</th></tr></thead><tbody>
          {coverage.map((c,i)=><tr key={c.route+":"+i}><td>{stages.find(s=>s.route===c.route)?.label??c.label}<small>{c.label}</small></td><td>{day(c.from)} – {day(c.to)}</td><td>{c.available?c.present+" / "+c.expected:"Нет доступа"}</td><td>{c.available?(c.missing.length?c.missing.map(v=>v.includes("|")?day(v.split("|")[0])+" ("+(v.endsWith("|sales")?"продажи":"показы")+ ")":c.reasons?.[v]?day(v)+" ("+c.reasons[v]+")":day(v)).join(", "):"Нет пропусков"):"Не проверено"}</td></tr>)}
        </tbody></table></div>}
      </section>}
      {data.groups.map(group=>{
        const groupKnown=group.stages.some(s=>s.state!=="unknown"),done=group.stages.filter(s=>s.state==="complete").length;
        return <article className="scheduler-group" key={group.id}>
          <div className="scheduler-group-head"><h2>{group.label}</h2><div className="scheduler-group-actions"><span>{groupKnown?done:"—"} из {group.stages.length} завершено</span><Action compact icon="play" disabled={queueDisabled||!group.stages.some(s=>s.canQueue&&!s.queued)} title={group.isolated?"Требуется сверка очередей":queueReason} onClick={()=>void command("start_market",group.id)}>Запустить {group.label}</Action></div></div>
          <progress aria-label={"Прогресс "+group.label} value={done} max={group.stages.length}/>
          {(group.isolated||group.stages.some(s=>s.isolated))&&<div className="scheduler-alert">Отдельная очередь ожидает сверки запроса. Независимые очереди продолжают работу.</div>}
          {data.engineVersion===8&&<div className="scheduler-lanes">{[["Основные выгрузки","core"],["Реклама","ads"]].map(([label,kind])=>{
            const lane=group.stages.filter(s=>s.lane?.endsWith("_"+kind)),active=lane.some(s=>s.state==="running"),isolated=lane.some(s=>s.isolated),complete=lane.length>0&&lane.every(s=>s.state==="complete"),count=lane.filter(s=>s.state==="complete").length;
            return <div key={kind}><strong>{label}</strong><span className={"scheduler-status scheduler-"+(isolated?"failed":active?"running":complete?"complete":"waiting")}><i/>{isolated?"Сверка":active?"Выполняется":complete?"Готово":data.paused?"Пауза":"Ожидание"}</span><small>{count} из {lane.length}</small></div>;
          })}</div>}
          <div className="scheduler-table-scroll"><table><colgroup><col className="scheduler-col-stage"/><col className="scheduler-col-status"/><col className="scheduler-col-time"/><col className="scheduler-col-attempts"/><col className="scheduler-col-action"/></colgroup><thead><tr><th>Этап</th><th>Статус</th><th>Последнее изменение</th><th>Попытки</th><th>Действие</th></tr></thead><tbody>
            {group.stages.map(stage=>{
              const retry=stage.state==="failed"||stage.state==="waiting",historical=!data.currentReport&&stage.lastState!=="unknown";
              const progress=stage.adProgressAt??stage.adObservedAt;
              const stalled=progress&&Date.now()-Date.parse(progress)>=30*60000;
              const waiting=waitingText(stageWait(data,group,stage));
              const completedWithWarning=stage.state==="complete"&&!!stage.warning;
              return <tr key={stage.route}><td><strong>{stage.label}</strong>{stage.detail&&<small>{historical?"Последний журнал: ":""}{stage.detail}</small>}{stage.warning&&<small className="scheduler-wait-reason">{historical?"Последний журнал · ":""}{warningText(stage.warning,data.targetDay)}{!historical&&stage.state==="complete"&&stage.retryAt&&" · Фоновая попытка не раньше "+time(stage.retryAt)}</small>}{progress&&(stage.state!=="complete"||stage.warning)&&<small className={stalled?"scheduler-wait-reason":undefined}>{stage.adProgressAt?"Последний прогресс":"Наблюдение с"} {time(progress)}{stalled?" · без новых подтверждений более 30 мин.":""}</small>}{waiting&&<small className="scheduler-wait-reason">{waiting}</small>}{stage.confirmed&&<small>Подтверждено за {day(stage.confirmed.day)} · {stage.confirmed.source==="manual"?"ручная загрузка":"планировщик"}{stage.confirmed.warning&&!stage.warning&&" · "+warningText(stage.confirmed.warning)}</small>}</td>
              <td><span className={"scheduler-status scheduler-"+(completedWithWarning?"warning":stage.state)}><i/>{completedWithWarning?"Загружено с предупреждением":stage.deferred&&["waiting","failed"].includes(stage.state)?"Пауза: нет прогресса":labels[stage.state]??"Нет данных"}</span>{historical&&<small>Ранее: {stage.lastState==="complete"&&stage.warning?"Загружено с предупреждением":labels[stage.lastState]}</small>}{stage.queued&&<small>Запрос сохранён</small>}</td>
              <td>{time(stage.updatedAt)}{historical&&<small>Предыдущий цикл</small>}{stage.confirmed&&<small>Подтверждение: {time(stage.confirmed.at)}</small>}</td><td>{stage.attempts??"—"}</td>
              <td><Action compact icon={stage.state==="complete"?"check":retry?"retry":"play"} disabled={queueDisabled||!stage.canQueue||stage.queued} title={stage.queued?"Запрос уже в очереди":stage.state==="complete"?"Этап завершён":(stage.isolated||group.isolated)?"Требуется сверка очередей":queueReason} onClick={()=>void command(retry?"retry":"start_stage",stage.route)}>{stage.state==="complete"?"Завершено":stage.queued?"В очереди":stage.state==="running"?"Выполняется":retry?"Повторить":"Запустить"}</Action></td></tr>;
            })}
          </tbody></table></div>
        </article>;
      })}
      <YandexHistory />
    </>}
  </section>;
}

function OzonRecovery({to}:{to:string}){
 const [summary,setSummary]=useState("");
 const [details,setDetails]=useState<{day:string;campaign_id:string;ids:string[];status:string;reason:string|null;retry_at:string|null}[]>([]);
 const [busy,setBusy]=useState(false);
 async function refresh(){
  setBusy(true);
  setDetails([]);
  const from=to.slice(0,8)+"01";
  const query="?from="+from+"&to="+to;
  const base="/api/agents/ozon-finance";
  try{
   const status=await fetch(base+"-ads/status"+query,{cache:"no-store"});
   if(status.status===403){setSummary("Для детализации нужен доступ к финансам Ozon.");return;}
   const progress=await status.json();
   if(!progress.ok)throw Error();
   const finance=await (await fetch(base+query+"&compact=1",{cache:"no-store"})).json();
   const ad=finance.advertising;
   if(!finance.ok||!ad||![ad.finance_total,ad.finance_direct,ad.finance_unallocated].every(Number.isFinite))throw Error();
   const money=(value:number)=>(-value).toLocaleString("ru-RU",{style:"currency",currency:"RUB"});
   const cpc=ad.cpc_comparison;
   const amount=(value:number|null)=>value==null?"нет разбивки":money(-value);
   const comparison=cpc?". Performance до корректировок "+amount(ad.performance_gross)+
     ". Корректировки CPC "+amount(cpc.adjustment)+". Бонусы CPC "+amount(cpc.bonus)+
     ". По кампаниям "+amount(ad.partial_performance_total)+". Разница с Seller "+amount(ad.performance_seller_gap)+
     ". Неизвестных кодов "+ad.unknown_codes.length+", операций с ними "+ad.unknown_type_operations+
     ". Составных операций "+ad.composite_operations+
     (ad.dictionary_pending_days?". Ожидают проверки справочника дней "+ad.dictionary_pending_days:""):"";
   setSummary(from+" — "+to+". Начислено "+money(ad.finance_total)+", распределено "+money(ad.finance_direct)+
    ", осталось "+money(ad.finance_unallocated)+". Распределение по артикулам "+(ad.allocation_complete?"завершено":"не завершено")+
    ". Статистика кампаний "+(ad.statistics_complete?"полная":"неполная")+". Сверено дней "+progress.complete_days+" из "+progress.expected_days+
    ". Осталось заданий "+progress.campaigns_pending+" из "+progress.campaigns_total+
    comparison+(finance.missing_days?.length?". Есть пропуски в начислениях.":""));
   setDetails(progress.task_details??[]);
  }catch{setSummary("Не удалось проверить распределение рекламы.");}
  finally{setBusy(false);}
 }
 return <section aria-label="Восстановление рекламы Ozon">
  <div className="scheduler-group-head"><h3>Реклама Ozon · с начала месяца по {to}</h3>
   <button type="button" disabled={busy} onClick={refresh}>{busy?"Проверяем…":"Проверить распределение"}</button></div>
  <p role="status">{summary}</p>
  {details.length>0&&<details><summary>Задания и архив · показано {details.length}</summary>
   {details.map((t,i)=><p key={i}>{day(t.day)} · {t.campaign_id==="CPO_SELECTED"?"Заказы":"Клики"} {t.ids.join(", ")} · {
    t.status==="archived"?"В архиве":t.status==="failed"?"Ошибка":t.status==="requested"?"Отчёт запрошен":"В очереди"}
    {t.reason&&" · "+t.reason}{t.retry_at&&" · повтор не раньше "+time(t.retry_at)}</p>)}
  </details>}
 </section>;
}
