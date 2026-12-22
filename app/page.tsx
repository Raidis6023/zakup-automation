import { level } from "@/lib/workspace/policy";
import { randomUUID } from "node:crypto";
import "./home-charts.css";
import Link from "next/link";
import { workActor } from "@/lib/workspace/server";
import { workScope } from "@/lib/workspace/server";
import { homeWidgets } from "@/lib/workspace/policy";
import HomeMarketplaceCards from "./HomeMarketplaceCards";

export const dynamic = "force-dynamic";

export default async function Home() {
  const widgets=homeWidgets(await workScope());
  const actor=await workActor();
  const pending=actor?.scope.role==="analyst" && level(actor.scope,"analytics") ? (await actor.db.from("unit_price_versions").select("id",{count:"exact",head:true}).eq("state","sent")).count : 0;
  // Share daily requests within this dashboard only, never across logins.
  const scope = randomUUID();
  const yesterday = new Date(Date.now() + 7 * 3600000 - 86400000).toISOString().slice(0, 10);

  return (
    <section aria-label="Главная страница">
      <div className="home-title-row">
        <div>
          <h1>Главная страница</h1>
          {pending ? <Link href="/analytics/new-products">Предложения к проверке · {pending}</Link> : null}
          <p>Основные рабочие пространства и быстрый доступ к разделам системы</p>
        </div>
      </div>
      {widgets.length>0 && <HomeMarketplaceCards key={scope} scope={scope} yesterday={yesterday} accessError="" widgets={widgets} />}
    </section>
  );
}
