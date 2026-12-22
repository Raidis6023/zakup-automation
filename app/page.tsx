import { financeSession } from "@/lib/yandex/finance-access";
import HomeMarketplaceCards from "./HomeMarketplaceCards";

export const dynamic = "force-dynamic";

export default async function Home() {
  // Use the same access rules and Krasnoyarsk reporting day as Management.
  const accessError = await financeSession().then(() => "", (error: unknown) =>
    error instanceof Error && /Недостаточно прав|Требуется авторизация/.test(error.message)
      ? "Нет доступа к финансовой аналитике."
      : "Не удалось проверить доступ к финансам. Обновите страницу."
  );
  const yesterday = new Date(Date.now() + 7 * 3600000 - 86400000).toISOString().slice(0, 10);

  return (
    <section aria-label="Главная страница">
      <div className="home-title-row">
        <div>
          <h1>Главная страница</h1>
          <p>Основные рабочие пространства и быстрый доступ к разделам системы</p>
        </div>
      </div>
      <HomeMarketplaceCards yesterday={yesterday} accessError={accessError} />
    </section>
  );
}
