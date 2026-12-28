import { canEditSkuStatus } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import { redirect } from "next/navigation";
import PageHeader from "../ui/PageHeader";
import VedNewProductsClient from "./VedNewProductsClient";
import SkuListTabsClient from "./SkuListTabsClient";
import { krasnoyarskToday, skuDay } from "@/lib/sku-list/model";
import { readSkuCatalog, skuListUser } from "@/lib/sku-list/server";
import "./sku-list.css";

export const dynamic = "force-dynamic";

export default async function SkuListPage() {
  if (!await skuListUser()) redirect("/login");
  const scope = await workScope();
  const {market,role}=scope;
  if (!role || (role==="category_manager"&&!market)) redirect("/");
  const yesterday = skuDay(krasnoyarskToday(), -1);
  const catalog = await readSkuCatalog().catch(error => {
    console.error("[SKU LIST CATALOG]", error);
    return null;
  });

  return (
    <main className="page sku-list-page">
      <div className="container sku-list-container">
        <PageHeader variant="sku-list" title="Список артикулов" />
        <SkuListTabsClient marketScope={market} catalog={market && catalog ? catalog.filter(c=>c.marketplace===market) : catalog} canEditStatus={canEditSkuStatus(scope)} canStop={role==="analyst"} initialFrom={skuDay(yesterday, -29)} initialTo={yesterday} />
        {!market && <VedNewProductsClient />}
      </div>
    </main>
  );
}
