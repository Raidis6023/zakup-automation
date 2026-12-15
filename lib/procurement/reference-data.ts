import { createAdminClient } from "@/lib/supabase/admin";
import { resolveTariffs, type TariffRow } from "@/lib/ved-calculation/tariffs";
import { procurementDay } from "./china-data";
import { packagingProductColumns, packagingUpdated, type PackagingProduct } from "./packaging";

export async function readPackagingProducts() {
  const admin = createAdminClient();
  const rows: PackagingProduct[] = [];
  const pageSize = 500;
  let after: string | undefined;
  let hasUpdateDate = true;
  for (;;) {
    let query = admin.from("products").select(hasUpdateDate ? packagingProductColumns + "," + packagingUpdated : packagingProductColumns)
      .eq("is_active", true).eq("supply_origin", "own_import").not("master_code", "is", null).order("id").limit(pageSize);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (hasUpdateDate && (error?.code === "42703" || error?.code === "PGRST204") && error.message.includes(packagingUpdated)) {
      hasUpdateDate = false;
      continue;
    }
    if (error) throw error;
    const page = (data ?? []) as unknown as PackagingProduct[];
    rows.push(...page.filter(row => row.master_code.trim()).map(row => ({
      ...row, master_code: row.master_code.trim(), procurement_packaging_updated_at: row.procurement_packaging_updated_at ?? null,
    })));
    if (page.length < pageSize) break;
    after = page.at(-1)!.id;
  }
  rows.sort((a, b) => a.offer_id.localeCompare(b.offer_id, "ru", { numeric: true }) || a.id.localeCompare(b.id));
  return { rows, hasUpdateDate };
}

export async function readProcurementTransportReferences() {
  const admin = createAdminClient();
  const asOf = procurementDay();
  const keys = ["usableVolumeM3", "maxPayloadKg", "truckVolume90M3", "truckVolume100M3", "truckPayloadKg"] as const;
  const results = await Promise.all(keys.map(key => admin.from("ved_tariff_history")
    .select("id,tariff_key,amount,effective_from,reason,created_at").eq("tariff_key", key)
    .lte("effective_from", asOf).order("effective_from", { ascending: false })
    .order("id", { ascending: false }).limit(1).maybeSingle()));
  const failed = results.find(result => result.error);
  if (failed?.error) throw failed.error;
  return resolveTariffs(results.flatMap(result => result.data ? [result.data as TariffRow] : []), asOf);
}

export async function readProcurementStockSources() {
  const admin = createAdminClient();
  const latestDate = (table: string) => admin.from(table).select("snapshot_date")
    .order("snapshot_date", { ascending: false }).limit(1).maybeSingle();
  const [avedex, oh, ozon, wbState, yandex, run] = await Promise.all([
    latestDate("own_stock_snapshots"), latestDate("responsible_storage_stock_snapshots"),
    latestDate("ozon_stock_snapshots"),
    admin.from("wb_sync_state").select("last_snapshot_id").eq("sync_key", "stocks").not("last_success_at", "is", null)
      .limit(1).maybeSingle(),
    admin.from("yandex_stock_sync_runs").select("snapshot_date").eq("status", "success")
      .order("snapshot_date", { ascending: false }).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("china_calculation_runs").select("own_stock_snapshot_date,responsible_storage_snapshot_date,ozon_stock_snapshot_date,wb_stock_snapshot_at,yandex_stock_snapshot_date")
      .order("calculated_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const wb = wbState.data?.last_snapshot_id ? await admin.from("wb_stock_product_snapshots").select("snapshot_at")
    .eq("snapshot_id", wbState.data.last_snapshot_id).order("snapshot_at", { ascending: false }).limit(1).maybeSingle() : null;
  return {
    runError: Boolean(run.error),
    sources: [
      { name: "АВЕДЭКС", date: avedex.data?.snapshot_date, used: run.data?.own_stock_snapshot_date, error: avedex.error, href: "/stocks" },
      { name: "Ответственное хранение", date: oh.data?.snapshot_date, used: run.data?.responsible_storage_snapshot_date, error: oh.error, href: "/stocks" },
      { name: "Ozon", date: ozon.data?.snapshot_date, used: run.data?.ozon_stock_snapshot_date, error: ozon.error, href: "/ozon/sales" },
      { name: "Wildberries", date: wb?.data?.snapshot_at, used: run.data?.wb_stock_snapshot_at, error: wbState.error ?? wb?.error, href: "/wildberries/sales" },
      { name: "Яндекс Маркет", date: yandex.data?.snapshot_date, used: run.data?.yandex_stock_snapshot_date, error: yandex.error, href: "/yandex-market/sales" },
    ],
  };
}
