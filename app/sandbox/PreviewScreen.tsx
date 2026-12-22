"use client";

import { useMemo } from "react";
import { usePathname } from "next/navigation";
import ButtonLink from "../ui/ButtonLink";
import PageHeader from "../ui/PageHeader";
import { workspaceBreadcrumbs } from "../ui/workspace-breadcrumb-routes";
import Drive from "../ved/documents/Drive";
import { useSandbox } from "./session";
import { visibleInPreview } from "./preview";
import s from "./sandbox.module.css";

export default function PreviewScreen(){
  const session=useSandbox();
  const path=usePathname().slice("/sandbox".length)||"/";
  const drive=session?.drive;
  const editor=session?.role==="all" || session?.role==="ved";
  const client=useMemo(()=>drive?.client(editor),[drive,editor]);
  if(!session || !client)return null;
  // No live fallback. Every new preview must explicitly supply its own isolated data source.
  if(path==="/ved/documents")return <Drive key={session.role+session.generation} client={client} favoriteMenu/>;
  const name=workspaceBreadcrumbs(path).at(-1)?.label;
  return <section className={s.content}>
    <PageHeader title={name || "Проверка изменений"}/>
    {path!=="/" && <p>{visibleInPreview(session.role,path)
      ? "Для этого раздела пока нет тестовой версии. Рабочие данные не загружены."
      : "Для выбранной роли раздел скрыт."}</p>}
    <div className={s.line}>
      <div><strong>ВЭД · Документы</strong>
        <p>Откройте меню файла или папки и проверьте добавление в избранное. Можно загрузить свой файл до 10 МБ. Файлы останутся в этой вкладке.</p>
      </div>
      <ButtonLink href="/sandbox/ved/documents" variant="primary">Открыть документы</ButtonLink>
    </div>
    <ButtonLink href="/admin/versions" prefetch={false}>Управление версиями</ButtonLink>
  </section>;
}
