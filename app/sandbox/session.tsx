"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChoiceField } from "../ui/WorkspaceDateFields";
import { useConfirmAction } from "../ui/ConfirmAction";
import WorkspaceModeSwitcher from "../WorkspaceModeSwitcher";
import { PreviewDrive } from "./drive";
import { marketplaceTool, previewHref, previewRoles, visibleInPreview } from "./preview";
import s from "./sandbox.module.css";

type Session = { role:string; choose:(role:string)=>void; drive:PreviewDrive; reset:()=>void; generation:number; alerts?:ReactNode };
const Context = createContext<Session|null>(null);
export const useSandbox = () => useContext(Context);

export function SandboxSession({children,alerts}:{children:ReactNode;alerts?:ReactNode}) {
  const [role,choose] = useState("all");
  const [drive,setDrive] = useState(()=>new PreviewDrive());
  useEffect(()=>()=>drive.dispose(),[drive]);
  const [generation,advance] = useState(0);
  const session = useMemo(()=>({role,choose,drive,generation,alerts,reset:()=>{
    setDrive(new PreviewDrive());
    advance(value=>value+1);
  }}),[role,drive,generation,alerts]);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

function SymbolIcon({kind}:{kind:"case"|"lab"|"undo"}) {
  const paths={
    lab:"M8 3h8m-6 0v7l-7 10q0 1 2 1h14q2 0 2-1l-7-10V3M7 14h10",
    case:"M4 7h16q2 0 2 2v10H2V9q0-2 2-2Zm4 0V4h8v3M2 12q10 4 20 0M12 13v3",
    undo:"M3 11a9 9 0 1 1 2 7M3 4v7h7",
  };
  return <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" aria-hidden="true"><path d={paths[kind]}/></svg>;
}

export function EnvironmentSwitch({sandbox}:{sandbox:boolean}) {
  const pathname=usePathname();
  // Only map screens with an explicitly registered, isolated implementation.
  const work=pathname==="/sandbox/ved/documents"?"/ved/documents":"/";
  const destination=pathname==="/ved/documents" || marketplaceTool(pathname) ? previewHref(pathname) : "/sandbox";
  return <div className={s.switcher} role="group" aria-label="Режим рабочего пространства">
    <Link href={sandbox?work:pathname} prefetch={false} aria-current={!sandbox?"page":undefined}
      onClick={event=>{if(!sandbox)event.preventDefault()}} aria-label="Рабочее" title="Рабочее">
      <SymbolIcon kind="case"/><span>Рабочее</span>
    </Link>
    <Link href={sandbox?pathname:destination} prefetch={false} aria-current={sandbox?"page":undefined}
      onClick={event=>{if(sandbox)event.preventDefault()}} aria-label="Песочница" title="Песочница">
      <SymbolIcon kind="lab"/><span>Песочница</span>
    </Link>
  </div>;
}

export function SandboxHeader(){
  const session=useSandbox();
  return <div className={"home-topbar-right "+s.header}>
    <div key={session?.generation}>{session?.alerts}</div>
    <Link href="/admin/versions" prefetch={false}>Управление версиями</Link>
    <WorkspaceModeSwitcher/>
  </div>;
}

export function SandboxToolbar(){
  const session=useSandbox();
  const router=useRouter();
  const pathname=usePathname();
  const confirm=useConfirmAction();
  if(!session) return null;
  return <div className={s.band} role="region" aria-label="Песочница">
    <SymbolIcon kind="lab"/>
    <div className={s.caption}><strong>Песочница</strong><span>Тестовые данные · До выхода или перезагрузки</span></div>
    <span className={s.label}>Просмотр от лица</span>
    <div className={s.role}>
      <ChoiceField label="Просмотр от лица" options={previewRoles} variant="field"
        value={session.role} onChange={role=>{
          session.choose(role);
          if (!visibleInPreview(role,pathname.slice("/sandbox".length)||"/")) router.replace("/sandbox");
        }}/>
    </div>
    <button className={s.reset} type="button" title="Сбросить тестовые изменения" aria-label="Сбросить тестовые изменения"
      onClick={async()=>{
        if(await confirm("Сбросить песочницу","Загруженные в песочницу файлы и изменения этой вкладки будут удалены. Рабочие документы сохранятся.")){
          session.reset();
          router.replace(pathname);
        }
      }}><SymbolIcon kind="undo"/></button>
  </div>;
}
