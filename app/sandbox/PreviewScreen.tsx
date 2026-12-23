"use client";

import { useMemo } from "react";
import { usePathname } from "next/navigation";
import ButtonLink from "../ui/ButtonLink";
import PageHeader from "../ui/PageHeader";
import { workspaceBreadcrumbs } from "../ui/workspace-breadcrumb-routes";
import Drive from "../ved/documents/Drive";
import HeatmapPage from "../order-heatmap/HeatmapPage";
import RepricerPilot from "../ozon/repricer/RepricerPilot";
import { marketplaceDemo } from "./marketplace-tools";
import { MARKETPLACES, marketplaceHref } from "../ui/marketplace-navigation";
import { useSandbox } from "./session";
import { marketplaceTool, previewHref, visibleInPreview } from "./preview";
import s from "./sandbox.module.css";

export default function PreviewScreen(){
  const session=useSandbox();
  const path=usePathname().slice("/sandbox".length)||"/";
  const drive=session?.drive;
  const editor=session?.role==="all" || session?.role==="ved";
  const client=useMemo(()=>drive?.client(editor),[drive,editor]);
  const tool=marketplaceTool(path);
  const slug=tool?.market.slug;
  const demo=useMemo(()=>slug ? marketplaceDemo(slug) : null,[slug]);
  if(!session || !client)return null;
  // No live fallback. Every new preview must explicitly supply its own isolated data source.
  if(tool && demo && visibleInPreview(session.role,path)){
    const key=[session.role,session.generation,tool.market.slug,tool.section].join(":");
    if(tool.section==="heatmap")return <HeatmapPage key={key} market={tool.market.slug} preview={demo.heatmap}/>;
    return <main className="page workspace-ui"><div className="container">
      <PageHeader title="Репрайсер" description={tool.market.label + " · Тестовые цены"}/>
      <RepricerPilot key={key} canRun offers={demo.offers} preview={demo}/>
    </div></main>;
  }
  if(path==="/ved/documents")return <Drive key={session.role+session.generation} client={client} favoriteMenu/>;
  const name=workspaceBreadcrumbs(path).at(-1)?.label;
  return <section className={s.content}>
    <PageHeader title={name || "Проверка изменений"}/>
    {path!=="/" && <p>{visibleInPreview(session.role,path)
      ? "Для этого раздела пока нет тестовой версии. Рабочие данные не загружены."
      : "Для выбранной роли раздел скрыт."}</p>}
    {path==="/" && MARKETPLACES.map(({slug,label})=>{
      const heatmap=marketplaceHref(slug,"heatmap"), repricer=marketplaceHref(slug,"repricer");
      if(!visibleInPreview(session.role,heatmap))return null;
      return <div key={slug} className={s.line}>
        <div><strong>{label}</strong><p>Проверьте заказы по часам и расчёт цен на тестовых товарах.</p></div>
        <ButtonLink href={previewHref(heatmap)} aria-label={"Тепловая карта · "+label}>Тепловая карта</ButtonLink>
        <ButtonLink href={previewHref(repricer)} aria-label={"Репрайсер · "+label}>Репрайсер</ButtonLink>
      </div>;
    })}
    <div className={s.line}>
      <div><strong>ВЭД · Документы</strong>
        <p>Откройте меню файла или папки и проверьте добавление в избранное. Можно загрузить свой файл до 10 МБ. Файлы останутся в этой вкладке.</p>
      </div>
      <ButtonLink href="/sandbox/ved/documents" variant="primary">Открыть документы</ButtonLink>
    </div>
    <ButtonLink href="/admin/versions" prefetch={false}>Управление версиями</ButtonLink>
  </section>;
}
