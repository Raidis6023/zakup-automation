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
  const yesterday = skuDay(krasnoyarskToday(), -1);
  const catalog = await readSkuCatalog().catch(error => {
    console.error("[SKU LIST CATALOG]", error);
    return null;
  });

  return (
    <main className="page sku-list-page">
      <div className="container sku-list-container">
        <PageHeader variant="sku-list" title="Список артикулов" />
        {catalog ? <SkuListTabsClient catalog={catalog} initialFrom={skuDay(yesterday, -29)} initialTo={yesterday} />
          : <p className="error-box" role="alert">Не удалось загрузить список артикулов и остатки.</p>}
        <VedNewProductsClient />
      </div>
    </main>
  );
}
