import { createHash } from "node:crypto";
import { financeSession } from "../../lib/yandex/finance-access";
import PageHeader from "../ui/PageHeader";
import Manager from "./Manager";
import "../ozon/financier/financier.css";
import "../components/finance/finance-workspace.css";
import "./manager.css";

export const dynamic = "force-dynamic";

async function ManagerReport() {
  // Use the same server-side access check as the three protected finance APIs.
  let scope,canImport=false;
  try {
    const { userId, sessionId,canImportOzon } = await financeSession();
    canImport=canImportOzon;
    scope = createHash("sha256").update(userId + ":" + sessionId).digest("hex");
  } catch (error) {
    const denied = error instanceof Error && /Недостаточно прав|Требуется авторизация/.test(error.message);
    return <p role="alert" className="ozf-panel">{denied
      ? "Для просмотра раздела нужен доступ к финансовой аналитике."
      : "Не удалось проверить доступ. Обновите страницу."}</p>;
  }

  const yesterday = new Date(new Date().getTime() + 7 * 3600000 - 86400000).toISOString().slice(0, 10);
  return <Manager key={scope} scope={scope} yesterday={yesterday} canImport={canImport} />;
}

export default function ManagerPage() {
  return <main className="ozf-page ozf-workspace-finance manager-page">
    <PageHeader variant="financier" title="Руководство"
      description="Сводные показатели и финансовый результат по маркетплейсам" />
    <ManagerReport />
  </main>;
}
