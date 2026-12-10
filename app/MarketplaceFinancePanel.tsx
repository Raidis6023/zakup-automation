import WorkspaceCollapsiblePanel from "./WorkspaceCollapsiblePanel";
import { marketplaceHref } from "./ui/marketplace-navigation";

type Marketplace = "ozon" | "wildberries" | "yandex";

const config = {
  ozon: {
    tone: "ozon",
    title: "Финансовая аналитика Ozon",
    href: marketplaceHref("ozon", "financier"),
  },
  wildberries: {
    tone: "wildberries",
    title: "Финансовая аналитика Wildberries",
    href: marketplaceHref("wildberries", "financier"),
  },
  yandex: {
    tone: "yandex",
    title: "Финансовая аналитика Яндекс Маркет",
    href: marketplaceHref("yandex-market", "financier"),
  },
} as const;

export default function MarketplaceFinancePanel({ marketplace }: { marketplace: Marketplace }) {
  const item = config[marketplace];
  return (
    <WorkspaceCollapsiblePanel
      tone={item.tone}
      icon="finance"
      title={item.title}
      subtitle="Детализация реализации и рекламной статистики по артикулам."
      actionHref={item.href}
      actionLabel="Открыть ИИ-финансиста"
      collapsible={false}
    />
  );
}
