import PageHeader from "../../ui/PageHeader";
import UsageTabs from "./UsageTabs";
import { dayAt } from "@/lib/usage/report";
import "./usage.css";

export const dynamic="force-dynamic";
export default function UsagePage(){
  return <section className="usage-page" aria-label="Статистика">
    <PageHeader variant="admin" title="Статистика"
      description="Разделы, инструменты, планировщик и обращения к серверу" />
    <UsageTabs today={dayAt()}/>
  </section>;
}
