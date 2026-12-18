import PageHeader from "../../ui/PageHeader";
import UsageClient from "./UsageClient";
import { dayAt } from "@/lib/usage/report";
import "./usage.css";

export const dynamic="force-dynamic";
export default function UsagePage(){
  return <section aria-label="Использование инструментов">
    <PageHeader variant="admin" title="Использование инструментов"
      description="Охват, результаты и трудности в работе с инструментами ПАНДЫ" />
    <UsageClient today={dayAt()}/>
  </section>;
}
