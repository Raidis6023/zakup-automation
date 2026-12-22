"use client";

import { useState, useTransition } from "react";
import { roles, rulesFor, type EditableRole, type Permissions, type Rule } from "@/lib/workspace/policy";
import { useConfirmAction } from "../../ui/ConfirmAction";
import Button from "../../ui/Button";
import { savePermissions } from "./actions";
import s from "./roles.module.css";

type Entry={
  role:EditableRole; count:number; revision:number; permissions:Permissions;
  history:{actor:string;date:string;revision:number;before:Permissions;after:Permissions}[];
};
function value(p:Permissions,r:Rule){ return p[r.key]??r.initial; }
function changes(rules:Rule[],before:Permissions,after:Permissions){
  return rules.filter(r=>value(before,r)!==value(after,r)).map(r=>
    r.group+" · "+r.label+" — "+r.levels[value(before,r)]+" → "+r.levels[value(after,r)]);
}

export default function RoleEditor({entries,senior}:{entries:Entry[];senior:boolean}){
  const [selected,select]=useState<EditableRole>("analyst");
  const [draft,setDraft]=useState<{permissions:Permissions;revision:number}|null>(null);
  const [message,notify]=useState("");
  const [pending,start]=useTransition();
  const ask=useConfirmAction();
  const current=entries.find(entry=>entry.role===selected)!;
  const rules=rulesFor(selected);
  const permissions=draft?.permissions??current.permissions;
  const diff=changes(rules,current.permissions,permissions);
  const dirty=diff.length>0;
  const disabled=pending||!senior;
  function edit(next:Permissions){
    setDraft({permissions:next,revision:draft?.revision??current.revision});
    notify("");
  }
  async function switchRole(role:EditableRole){
    if(role===selected)return;
    if(dirty && !await ask("Отменить правки","Несохранённые изменения роли «"+roles[selected]+"» будут потеряны."))return;
    select(role);setDraft(null);notify("");
  }
  async function submit(){
    if(!senior||!dirty||!draft||pending)return;
    if(!await ask("Сохранить права","Роль «"+roles[selected]+"». Активных сотрудников — "+current.count+
      ". Изменений — "+diff.length+". Новые права начнут действовать со следующего запроса."))return;
    start(async()=>{
      try{
        const error=await savePermissions(selected,draft.revision,permissions);
        if(error){notify(error);return;}
        setDraft(null);
        notify("Права сохранены. В открытых вкладках обновите страницу.");
      }catch{notify("Не удалось подтвердить сохранение. Обновите страницу перед повторной попыткой.");}
    });
  }
  return <div className={s.panel}>
    <div role="group" aria-label="Рабочая роль" className={s.tabs}>
      {entries.map(({role})=><button type="button" key={role} aria-pressed={selected===role}
        disabled={pending} onClick={()=>switchRole(role)}>{roles[role]}</button>)}
    </div>
    <div className={s.bar}>
      <div><strong>{roles[selected]}</strong><span>Активных сотрудников — {current.count}</span></div>
      {senior && <div className={s.tools}>
        <Button variant="secondary" disabled={pending||!changes(rules,{},permissions).length}
          onClick={()=>edit({})}>По умолчанию</Button>
        <Button variant="secondary" disabled={pending||!dirty} onClick={()=>{setDraft(null);notify("");}}>Отменить</Button>
        <Button disabled={pending||!dirty} onClick={submit}>{pending?"Сохранение…":"Сохранить"+(dirty?" · "+diff.length:"")}</Button>
      </div>}
    </div>
    {message&&<div className={s.notice} role="status">{message}</div>}
    {selected==="category_manager"&&<p className={s.help}>Каждый менеджер видит только свою площадку. Её назначают в разделе «Сотрудники».</p>}
    {dirty&&<details className={s.notice} open><summary>Изменения перед сохранением · {diff.length}</summary>
      <ul>{diff.map(line=><li key={line}>{line}</li>)}</ul></details>}
    <div className={s.grid}>
      {[...new Set(rules.map(r=>r.group))].map(group=><section key={group} aria-label={group} className={s.block}>
        <h2>{group}</h2>
        {rules.filter(r=>r.group===group).map(r=>
          <label key={r.key} className={s.line} data-changed={value(current.permissions,r)!==value(permissions,r)}>
            <span>{r.label}</span>
            <select aria-label={group+" · "+r.label} disabled={disabled} value={value(permissions,r)}
              onChange={e=>edit({...permissions,[r.key]:Number(e.currentTarget.value)})}>
              {r.levels.map((label,n)=><option key={n} value={n}>{label}</option>)}
            </select>
          </label>)}
      </section>)}
    </div>
    <p className={s.help}>Документы изменяет только менеджер ВЭД. Финансовые настройки изменяет только КМ своей площадки. Виджеты на Главной можно включить отдельно от «Руководства».</p>
    <details className={s.history} key={selected}><summary>История изменений</summary>
      {!current.history.length&&<p>Действуют исходные настройки роли.</p>}
      {current.history.map(e=><div key={e.revision}><strong>{e.date} · {e.actor}</strong>
        <ul>{changes(rules,e.before,e.after).map(line=><li key={line}>{line}</li>)}</ul>
      </div>)}
    </details>
  </div>;
}
