import PageHeader from "../../ui/PageHeader";
import UsageClient from "./UsageClient";
import { dayAt } from "@/lib/usage/report";
import "./usage.css";

export const dynamic="force-dynamic";
export default function UsagePage(){
  return <section className="usage-page" aria-label="Статистика">
    <PageHeader variant="admin" title="Статистика"
      description="Посещаемость разделов, использование инструментов и работа планировщика" />
    <UsageClient today={dayAt()}/>
  </section>;
}
