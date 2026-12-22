import { createHash } from "node:crypto";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { financeSession } from "../../../lib/yandex/finance-access";
import { marketplaceHref } from "../../ui/marketplace-navigation";
import FinanceView from "./finance-view";

export default async function FinanceWorkspace({ market, children }: {
  market: "ozon" | "wb" | "yandex";
  children: ReactNode;
}) {
  let scope: string;
  try {
    const { userId, sessionId } = await financeSession(market);
    scope = createHash("sha256").update(userId + ":" + sessionId).digest("hex");
  } catch (error) {
    if (market === "yandex") redirect(marketplaceHref("yandex-market", "sales"));
    const denied = error instanceof Error && /Недостаточно прав|Требуется авторизация/.test(error.message);
    return <p role="alert" className="ozf-panel">{denied
      ? "Для просмотра раздела нужен доступ к финансовой аналитике."
      : "Не удалось проверить доступ. Обновите страницу."}</p>;
  }
  return <FinanceView key={scope + market} scope={scope} market={market}>{children}</FinanceView>;
}
