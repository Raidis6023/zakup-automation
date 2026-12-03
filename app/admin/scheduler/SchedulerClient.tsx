"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import type {ReactNode} from "react";
import Link from "next/link";

type Evidence={at:string;day:string;source:string};
type Stage={route:string;label:string;state:string;lastState:string;detail:string;updatedAt:string|null;retryAt:string|null;attempts:number|null;canQueue:boolean;canRetry:boolean;queued:boolean;confirmed:Evidence|null};
type Group={id:string;label:string;isolated:boolean;stages:Stage[]};
type Coverage={route:string;label:string;from:string;to:string;expected:number;available:boolean;present:number|null;missing:string[]};
type Snapshot={ok:true;day:string;targetDay:string;reportDay:string|null;reportTargetDay:string|null;checkedAt:string|null;online:boolean;currentReport:boolean;blocked:boolean;quarantined:string[];queueWindowOpen:boolean;queueAvailable:boolean;auditAvailable:boolean;journalCode:string;journalConfigured:boolean;capabilities:{pause:boolean;resume:boolean;containerStart:boolean};groups:Group[];coverage:Coverage[]|null};
type Command="start_all"|"start_market"|"start_stage"|"retry_failed"|"retry";
type Glyph="play"|"pause"|"retry"|"diagnostics"|"check";
const endpoint="/api/admin/scheduler";
const labels:Record<string,string>={complete:"Завершено",running:"Выполняется",waiting:"Ожидает повтор",failed:"Ошибка",pending:"В очереди",unknown:"Нет данных"};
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
    disabled={disabled} title={title} aria-expanded={expanded} onClick={onClick}><GlyphIcon kind={icon}/><span>{children}</span></button>;
}
export default function SchedulerClient(){
  const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState<string|null>(null),[refreshing,setRefreshing]=useState(false);
  const [diagnostics,setDiagnostics]=useState(false),[coverage,setCoverage]=useState<Coverage[]|null>(null),[diagnosticBusy,setDiagnosticBusy]=useState(false),[diagnosticError,setDiagnosticError]=useState("");
  const latest=useRef(0),commandLock=useRef(false);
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
    void refresh(controller.signal);
    const timer=setInterval(()=>void refresh(controller.signal),15000);
    return ()=>{clearInterval(timer);controller.abort();};
  },[refresh]);
  async function diagnose(){
    if(diagnosticBusy)return;
    setDiagnostics(true);setDiagnosticBusy(true);setDiagnosticError("");
    try{
      const res=await fetch(endpoint+"?diagnostics=1",{cache:"no-store"});
      const payload=await res.json() as Snapshot;
      if(!res.ok||payload.ok!==true)throw Error();
      // The regular heartbeat poll owns the live snapshot. Diagnostic evidence
      // is displayed independently and labelled with its requested period.
      setCoverage(payload.coverage);
      await refresh();
    }catch{setDiagnosticError("Не удалось проверить покрытие данных.");}finally{setDiagnosticBusy(false);}
  }
  async function command(action:Command,selector=""){
    if(!data||error||!data.online||!data.queueAvailable||!data.queueWindowOpen||data.blocked||commandLock.current)return;
    commandLock.current=true;setBusy(action+selector);setMessage("");
    try{
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,targetDay:data.targetDay,...(action==="start_market"?{marketplace:selector}:selector?{route:selector}:{})})});
      const body=await res.json();
      setMessage(res.ok&&body.ok?body.message:body.error||"Команда не поставлена в очередь.");
      await refresh();
    }catch{setMessage("Ответ на команду не получен. Проверьте очередь перед повтором.");await refresh();}
    finally{commandLock.current=false;setBusy(null);}
  }
  const stages=data?.groups.flatMap(g=>g.stages)??[];
  const known=stages.filter(s=>s.state!=="unknown").length;
  const completed=stages.filter(s=>s.state==="complete").length,failed=stages.filter(s=>s.state==="failed").length;
  const pending=stages.filter(s=>s.canQueue&&!s.queued);
  const retryable=pending.filter(s=>s.canRetry);
  const queueDisabled=!!busy||!!error||!data?.online||!data.queueAvailable||!data.queueWindowOpen||data.blocked;
  const queueReason=!data?.online?"Нет актуальной связи с планировщиком. Контейнер из приложения не запускается.":data.blocked?"Требуется сверка предыдущей операции.":!data.queueAvailable?"Не удалось подтвердить состояние очереди.":!data.queueWindowOpen?"Приоритетные команды принимаются с 08:00 до 23:50 (Красноярск).":"Выполняются только доступные незавершённые этапы с учётом расписания и лимитов.";
  const unsupported="Команда не поддерживается действующим серверным планировщиком.";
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
        <Action primary icon="play" disabled={queueDisabled||!pending.length} title={"Приоритетный запуск через действующую очередь. "+queueReason} onClick={()=>void command("start_all")}>Запустить планировщик</Action>
        <Action icon="pause" disabled title={unsupported}>Приостановить очередь</Action>
        <Action icon="play" disabled title={unsupported}>Продолжить очередь</Action>
        <Action icon="retry" disabled={queueDisabled||!retryable.length} title={queueReason} onClick={()=>void command("retry_failed")}>Повторить неуспешные</Action>
        <Action icon="diagnostics" disabled={diagnosticBusy} expanded={diagnostics} title="Проверить журнал и покрытие данных в базе" onClick={()=>diagnostics?setDiagnostics(false):void diagnose()}>{diagnosticBusy?"Проверяем…":"Диагностика"}</Action>
      </div>
      {!data.online&&<div className="scheduler-alert" role="alert">{causes[data.journalCode]??"Нет актуального журнала."} Запуск недоступен до восстановления связи.</div>}
      {data.blocked&&<div className="scheduler-alert" role="alert">Очередь остановлена: предыдущий запрос не подтверждён. Повтор недоступен до сверки.</div>}
      {!data.queueAvailable&&<div className="scheduler-alert">Не удалось подтвердить состояние очереди в БД. Команды заблокированы.</div>}
      {data.online&&!data.queueWindowOpen&&<div className="scheduler-note">Приоритетные команды доступны с 08:00 до 23:50 по Красноярску. Утреннее расписание не меняется.</div>}
      {data.reportTargetDay&&!data.currentReport&&<div className="scheduler-note">Последний доступный журнал относится к данным за {day(data.reportTargetDay)}. Его результаты не считаются результатами текущего цикла.</div>}
      {data.currentReport&&!data.online&&<div className="scheduler-note">Ниже отображено последнее известное состояние текущего цикла. Оно может быть устаревшим.</div>}
      <p className="scheduler-command-caption">Запуск ставит незавершённые этапы в штатную очередь. Пауза и продолжение всей очереди недоступны в текущей версии планировщика.</p>
      {message&&<div className="scheduler-note" role="status">{message}</div>}
      {diagnostics&&<section className="scheduler-diagnostics" aria-label="Диагностика планировщика">
        <div className="scheduler-group-head"><h2>Диагностика</h2><button type="button" disabled={diagnosticBusy} onClick={()=>void diagnose()}>Проверить повторно</button></div>
        <dl><dt>Журнал</dt><dd>{causes[data.journalCode]??"Неизвестное состояние"}</dd>
          <dt>Настройка пути</dt><dd>{data.journalConfigured?"Переменная журнала задана":"Используется резервный путь"}</dd>
          <dt>Дата последнего журнала</dt><dd>{day(data.reportTargetDay)}</dd>
          <dt>Очередь в БД</dt><dd>{data.queueAvailable?"Доступна":"Не подтверждена"}</dd>
          <dt>Аудит завершений</dt><dd>{data.auditAvailable?"Доступен":"Не подтверждён"}</dd>
          <dt>Управление контейнером</dt><dd>Не предусмотрено текущими правами приложения. Отсутствие связи не доказывает остановку контейнера.</dd>
        </dl>
        <h3>Фактическое покрытие данных</h3><p className="scheduler-muted">Проверяются сохранённые отметки покрытия. Это не заменяет подтверждение всех операций этапа. Отсутствие записи не означает нулевые продажи.</p>
        {diagnosticBusy&&<p role="status">Читаем сведения из БД…</p>}
        {diagnosticError&&<p role="alert">{diagnosticError}</p>}
        {coverage&&<div className="scheduler-table-scroll"><table><thead><tr><th>Источник</th><th>Период</th><th>Покрытие</th><th>Неподтверждённые даты</th></tr></thead><tbody>
          {coverage.map((c,i)=><tr key={c.route+":"+i}><td>{stages.find(s=>s.route===c.route)?.label??c.label}<small>{c.label}</small></td><td>{day(c.from)} – {day(c.to)}</td><td>{c.available?c.present+" / "+c.expected:"Нет доступа"}</td><td>{c.available?(c.missing.length?c.missing.map(v=>v.includes("|")?day(v.split("|")[0])+" ("+(v.endsWith("|sales")?"продажи":"показы")+")":day(v)).join(", "):"Нет пропусков"):"Не проверено"}</td></tr>)}
        </tbody></table></div>}
      </section>}
      {data.groups.map(group=>{
        const groupKnown=group.stages.some(s=>s.state!=="unknown"),done=group.stages.filter(s=>s.state==="complete").length;
        return <article className="scheduler-group" key={group.id}>
          <div className="scheduler-group-head"><h2>{group.label}</h2><div className="scheduler-group-actions"><span>{groupKnown?done:"—"} из {group.stages.length} завершено</span><Action compact icon="play" disabled={queueDisabled||!group.stages.some(s=>s.canQueue&&!s.queued)} title={group.isolated?"Требуется сверка Ozon":queueReason} onClick={()=>void command("start_market",group.id)}>Запустить {group.label}</Action></div></div>
          <progress aria-label={"Прогресс "+group.label} value={done} max={group.stages.length}/>
          {group.isolated&&<div className="scheduler-alert">По последнему журналу Ozon ожидает сверки предыдущего запроса. WB и Яндекс не блокируются этой изоляцией.</div>}
          <div className="scheduler-table-scroll"><table><colgroup><col className="scheduler-col-stage"/><col className="scheduler-col-status"/><col className="scheduler-col-time"/><col className="scheduler-col-attempts"/><col className="scheduler-col-action"/></colgroup><thead><tr><th>Этап</th><th>Статус</th><th>Последнее изменение</th><th>Попытки</th><th>Действие</th></tr></thead><tbody>
            {group.stages.map(stage=>{
              const retry=stage.state==="failed"||stage.state==="waiting",historical=!data.currentReport&&stage.lastState!=="unknown";
              return <tr key={stage.route}><td><strong>{stage.label}</strong>{stage.detail&&<small>{historical?"Последний журнал: ":""}{stage.detail}</small>}{stage.retryAt&&Date.parse(stage.retryAt)>Date.now()&&<small>Ожидание лимита до {time(stage.retryAt)}</small>}{stage.confirmed&&<small>Подтверждено за {day(stage.confirmed.day)} · {stage.confirmed.source==="manual"?"ручная загрузка":"планировщик"}</small>}</td>
              <td><span className={"scheduler-status scheduler-"+stage.state}><i/>{labels[stage.state]??"Нет данных"}</span>{historical&&<small>Ранее: {labels[stage.lastState]}</small>}{stage.queued&&<small>Запрошен приоритет</small>}</td>
              <td>{time(stage.updatedAt)}{historical&&<small>Предыдущий цикл</small>}{stage.confirmed&&<small>Подтверждение: {time(stage.confirmed.at)}</small>}</td><td>{stage.attempts??"—"}</td>
              <td><Action compact icon={stage.state==="complete"?"check":retry?"retry":"play"} disabled={queueDisabled||!stage.canQueue||stage.queued} title={stage.queued?"Запрос уже в очереди":stage.state==="complete"?"Этап завершён":group.isolated?"Требуется сверка Ozon":queueReason} onClick={()=>void command(retry?"retry":"start_stage",stage.route)}>{stage.state==="complete"?"Завершено":stage.queued?"Запрошено":stage.state==="running"?"Выполняется":retry?"Повторить":"Запустить"}</Action></td></tr>;
            })}
          </tbody></table></div>
        </article>;
      })}
    </>}
  </section>;
}
