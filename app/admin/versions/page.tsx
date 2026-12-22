import {requireSandboxAdmin} from "@/lib/sandbox/access";
import {profileNames} from "@/lib/sandbox/profiles";
import {features,stageLabel,type Stage} from "@/lib/sandbox/catalog";
import PageHeader from "../../ui/PageHeader";
import ButtonLink from "../../ui/ButtonLink";
import ReleaseButton from "./ReleaseButton";
import s from "../../sandbox/sandbox.module.css";

export const dynamic="force-dynamic";
const date=new Intl.DateTimeFormat("ru-RU",{timeZone:"Asia/Krasnoyarsk",dateStyle:"short",timeStyle:"short"});
type Entry={feature:string; revision:number; stage:Stage; created_at:string; actor:string};
export default async function Versions(){
  const {db,senior}=await requireSandboxAdmin();
  const catalog=Object.values(features);
  const results=await Promise.all(catalog.map(f=>db.from("sandbox_feature_history")
    .select("feature,revision,stage,created_at,actor").eq("feature",f.id)
    .order("revision",{ascending:false}).limit(30)));
  const events:Entry[]=results.flatMap(r=>r.data??[]).sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,30);
  const names=await profileNames(db,events.map(e=>e.actor));
  return <section className={s.content}>
    <PageHeader title="Управление версиями" variant="admin"
      description="Проверка и выпуск отдельных функций. Публикация доступна старшему администратору."/>
    {catalog.map((feature,i)=>{
      const {data,error}=results[i];
      const current:Entry|undefined=data?.[0];
      const stage=current?.stage??"draft";
      return <div className={s.line} key={feature.id}>
        <div><strong>{feature.title}</strong><p>{feature.description}</p></div>
        <span role="status">{error?"Статус недоступен":stageLabel[stage]}</span>
        <ButtonLink href={feature.href} prefetch={false}>В песочницу</ButtonLink>
        {senior&&!error&&<ReleaseButton key={current?.revision??0} id={feature.id} title={feature.title} stage={stage} revision={current?.revision??0}/>}
      </div>
    })}
    <h2>История изменений</h2>
    {results.some(r=>r.error)?<p role="alert">Не удалось загрузить журнал версий.</p>:!events.length?<p>Изменений пока нет.</p>:
    <ol className={s.history}>{events.map(event=>
      <li key={event.feature+event.revision}><time dateTime={event.created_at}>{date.format(new Date(event.created_at))}</time>
      <span>{catalog.find(f=>f.id===event.feature)?.title}</span><b>{stageLabel[event.stage]}</b>
      <span title={event.actor}>{names.get(event.actor) || event.actor.slice(0,8)}</span></li>)}</ol>}
  </section>;
}
