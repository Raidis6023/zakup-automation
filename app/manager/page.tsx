import { financeAccess } from "../../lib/yandex/finance-access";
import PageHeader from "../ui/PageHeader";
import Manager from "./Manager";
import "../ozon/financier/financier.css";
import "../components/finance/finance-workspace.css";
import "./manager.css";

export const dynamic = "force-dynamic";

async function ManagerReport() {
  // Use the same server-side access check as the three protected finance APIs.
  let db;
  try {
    db = await financeAccess();
  } catch (error) {
    const denied = error instanceof Error && /Недостаточно прав|Требуется авторизация/.test(error.message);
    return <p role="alert" className="ozf-panel">{denied
      ? "Для просмотра раздела нужен доступ к финансовой аналитике."
      : "Не удалось проверить доступ. Обновите страницу."}</p>;
  }

  // A WB-only report still needs the Ozon name. Do not load Ozon financials for it.
  const names = new Map<string, string>();
  let catalogIncomplete = false;
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from("products").select("master_code,name")
      .not("master_code", "is", null).not("name", "is", null)
      .order("id").range(offset, offset + 999);
    if (error || !data) { catalogIncomplete = true; break; }
    for (const product of data) {
      const code = product.master_code?.trim();
      if (code && product.name && !names.has(code)) names.set(code, product.name);
    }
    if (data.length < 1000) break;
  }

  const yesterday = new Date(new Date().getTime() + 7 * 3600000 - 86400000).toISOString().slice(0, 10);
  return <Manager names={Object.fromEntries(names)} yesterday={yesterday} catalogIncomplete={catalogIncomplete} />;
}

export default function ManagerPage() {
  return <main className="ozf-page ozf-workspace-finance manager-page">
    <PageHeader variant="financier" title="Руководитель"
      description="Сводные показатели и финансовый результат по маркетплейсам" />
    <ManagerReport />
  </main>;
}
