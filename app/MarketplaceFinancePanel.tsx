import WorkspaceCollapsiblePanel from "./WorkspaceCollapsiblePanel";

type Marketplace = "ozon" | "wildberries" | "yandex";

const config = {
  ozon: {
    tone: "ozon",
    title: "Финансовая аналитика Ozon",
    href: "/ozon/financier",
  },
  wildberries: {
    tone: "wildberries",
    title: "Финансовая аналитика Wildberries",
    href: "/wildberries/financier",
  },
  yandex: {
    tone: "yandex",
    title: "Финансовая аналитика Яндекс Маркет",
    href: "/yandex-market/financier",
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
