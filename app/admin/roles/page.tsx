import { requireSandboxAdmin } from "@/lib/sandbox/access";
import { profileNames } from "@/lib/sandbox/profiles";
import { editableRoles, validPermissions } from "@/lib/workspace/policy";
import PageHeader from "../../ui/PageHeader";
import RoleEditor from "./RoleEditor";

export const dynamic="force-dynamic";

export default async function RoleSettings(){
  const {db,senior}=await requireSandboxAdmin();
  const rows=await Promise.all(editableRoles.map(async role=>{
    const [events,staff]=await Promise.all([
      db.from("work_role_history").select("revision,permissions,previous,actor,changed_at")
        .eq("role_key",role).order("revision",{ascending:false}).limit(10),
      db.from("app_user_access").select("user_id",{count:"exact",head:true})
        .eq("system_role",role).eq("is_blocked",false)
    ]);
    if(events.error || staff.error || staff.count===null ||
       !events.data.every(e=>validPermissions(role,e.permissions)&&validPermissions(role,e.previous))) return null;
    return {role,events:events.data,count:staff.count};
  }));
  if(rows.some(row=>!row))return <p role="alert">Не удалось загрузить настройки ролей. Изменения недоступны.</p>;
  const names=await profileNames(db,rows.flatMap(row=>row?.events.map(e=>e.actor)??[]));
  const entries=rows.flatMap(row=>row?[{
    role:row.role,count:row.count,revision:row.events[0]?.revision??0,permissions:row.events[0]?.permissions??{},
    history:row.events.map(e=>({revision:e.revision,before:e.previous,after:e.permissions,
      actor:names.get(e.actor)||"Старший администратор",date:new Date(e.changed_at).toLocaleString("ru-RU",{
        timeZone:"Asia/Krasnoyarsk",dateStyle:"short",timeStyle:"short"
      })}))
  }]:[]);
  return <section aria-label="Роли и права">
    <PageHeader variant="admin" title="Роли и права"
      description={senior?"Настройки действуют для всех сотрудников с выбранной рабочей ролью.":"Изменять права может только старший администратор."}/>
    <RoleEditor entries={entries} senior={senior}/>
  </section>;
}
