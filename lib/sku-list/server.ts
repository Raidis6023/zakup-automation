import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { netDeliveredEntries, type ConfirmedReturn, type Line } from "@/lib/yandex/finance";
import type { CatalogArticle, GlobalFlag, MarketPeriod, Metrics, PeriodMetrics } from "./model";

type Db = ReturnType<typeof createAdminClient>;
type QueryPage<T> = { data: T[] | null; error: unknown };
async function pages<T>(read: (start: number, end: number) => PromiseLike<QueryPage<T>>) {
  const rows: T[] = [];
  for (let start = 0;; start += 1000) {
    const { data, error } = await read(start, start + 999);
    if (error || !data) throw error ?? new Error("Нет ответа базы");
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
function unwrap<T>({ data, error }: { data: T | null; error: unknown }): T {
  if (error || data == null) throw error ?? new Error("Нет ответа базы");
  return data;
}

export async function skuListUser() {
  const session = await createClient();
  const { data, error } = await session.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  const access = await createAdminClient().from("app_user_access").select("is_blocked")
    .eq("user_id", data.claims.sub).maybeSingle();
  return !access.error && access.data && !access.data.is_blocked ? data.claims.sub : null;
}

export async function readSkuCatalog(): Promise<CatalogArticle[]> {
  const admin = createAdminClient();
  const cards: CatalogArticle[] = unwrap(await admin.rpc("sku_list_live_catalog"));
  // The live catalog contains only in-stock rows. Keep flags editable by ENOT
  // for imports that have sold out, without adding zero rows to the default view.
  try {
    const [products, flags, sources] = await Promise.all([
      pages<{master_code: string; offer_id: string; name: string | null; main_photo_url: string | null}>((start, end) =>
        admin.from("proc_china_products").select("master_code,offer_id,name,main_photo_url")
          .order("id").range(start, end)),
      pages<{master_code: string; flag: GlobalFlag}>((start, end) =>
        admin.from("sku_product_flags").select("master_code,flag").order("master_code").order("flag").range(start, end)),
      pages<{code:string;source:string;version:string|null;article:string|null}>((start,end) =>
        admin.from("proc_assortment_catalog").select("code,source,version,article").order("code").range(start,end)),
    ]);
    const known = new Set(cards.map(c => c.enot));
    for (const row of [...products,...sources.filter(s=>s.source==="stopped").map(s=>({
      master_code:s.code,offer_id:s.article??s.code,name:null,main_photo_url:null,
    }))]) {
      const enot = row.master_code.trim();
      if (!enot || known.has(enot)) continue;
      known.add(enot);
      cards.push({ marketplace: "warehouse", procurementOnly: true, enot, item: enot,
        article: row.offer_id || enot, name: row.name, photo: row.main_photo_url, sku: null, status: "Активный",
        flags: flags.filter(f => f.master_code === enot).map(f => f.flag) });
    }
    const index=new Map(sources.map(s=>[s.code,{source:s.source,version:s.version}]));
    for(const card of cards) if(card.enot) card.supply=index.get(card.enot);
  } catch (error) {
    console.error("[SKU PROCUREMENT SEARCH]", error);
  }
  return cards;
}

function increment(rows: Map<string, Metrics>, item: string, key: "revenue" | "purchases", amount: number) {
  const row = rows.get(item) ?? { item, revenue: null, purchases: null };
  row[key] = (row[key] ?? 0) + amount;
  rows.set(item, row);
}

async function ozonPeriod(db: Db, from: string, to: string): Promise<MarketPeriod> {
  const args = { p_from: from, p_to: to, p_account: "main" };
  const [revenue, buyoutsResult, financeDays, mapping] = await Promise.all([
    pages<{ sku: string; revenue: string | number }>((start, end) =>
      db.rpc("ozon_finance_sales_revenue", args).order("sku").range(start, end)),
    db.rpc("sku_list_ozon_buyouts", args),
    db.from("ozon_finance_sync_days").select("day").eq("account_key", "main").gte("day", from).lte("day", to),
    pages<{ sku: string; offer_id: string | null }>((start, end) => db.from("ozon_resolved_skus")
      .select("sku,offer_id").eq("account_key", "main").order("sku").range(start, end)),
  ]);
  const buyouts: { rows: { item: string; purchases: number }[]; covered: number } = unwrap(buyoutsResult);
  const offer = new Map(mapping.map(row => [String(row.sku), row.offer_id]));
  const rows = new Map<string, Metrics>();
  revenue.forEach(row => {
    const item = offer.get(String(row.sku));
    if (item) increment(rows, item, "revenue", Number(row.revenue));
  });
  buyouts.rows.forEach(row => {
    increment(rows, row.item, "purchases", row.purchases);
  });
  return { rows: [...rows.values()], revenueDays: unwrap(financeDays).length, purchaseDays: buyouts.covered };
}

async function wbPeriod(db: Db, from: string, to: string): Promise<MarketPeriod> {
  const report: { rows: Metrics[]; covered: number } = unwrap(await db.rpc("sku_list_wb_finance", { p_from: from, p_to: to }));
  return { rows: report.rows, revenueDays: report.covered, purchaseDays: report.covered };
}

async function yandexPeriod(db: Db, from: string, to: string): Promise<MarketPeriod> {
  const [snapshotsResult, storedLines] = await Promise.all([
    db.from("yandex_finance_daily_snapshots").select("snapshot_day")
      .gte("snapshot_day", from).lte("snapshot_day", to),
    pages<{ snapshot_day: string; payload: Line }>((start, end) => db.from("yandex_finance_daily_lines")
      .select("snapshot_day,payload").gte("snapshot_day", from).lte("snapshot_day", to)
      .eq("payload->>source", "income").order("snapshot_day").order("line_index").range(start, end)),
  ]);
  const days = new Set(unwrap(snapshotsResult).map(row => row.snapshot_day));
  const lines = storedLines.filter(row => days.has(row.snapshot_day) && row.payload.orderDate === row.snapshot_day)
    .map(row => row.payload);
  const orders = [...new Set(lines.map(line => line.orderId).filter(Boolean))];
  const confirmed: ConfirmedReturn[] = [];
  for (let index = 0; index < orders.length; index += 150) {
    const matches = await pages<{ return_id: string; order_id: string; shop_sku: string; quantity: number }>(
      (start, end) => db.from("yandex_return_items").select("return_id,order_id,shop_sku,quantity")
        .in("order_id", orders.slice(index, index + 150))
        .order("return_id").order("order_id").order("shop_sku").range(start, end));
    const ids = [...new Set(matches.map(row => row.return_id))];
    for (let offset = 0; offset < ids.length; offset += 150) {
      const confirmedIds = new Set(unwrap(await db.from("yandex_returns").select("return_id")
        .in("return_id", ids.slice(offset, offset + 150)).eq("return_type", "RETURN").eq("refund_status", "REFUNDED"))
        .map(row => row.return_id));
      for (const row of matches) if (confirmedIds.has(row.return_id)) {
        confirmed.push({ return_id: row.return_id, order_id: row.order_id, article: row.shop_sku, quantity: row.quantity });
      }
    }
  }
  const rows = new Map<string, Metrics>();
  for (const row of netDeliveredEntries(lines, confirmed)) {
    increment(rows, row.article, "revenue", row.netAmount);
    increment(rows, row.article, "purchases", row.netQuantity);
  }
  for (const row of rows.values()) if (row.revenue !== null) row.revenue /= 100;
  return { rows: [...rows.values()], revenueDays: days.size, purchaseDays: days.size };
}

export async function readSkuPeriod(from: string, to: string, market?: import("./model").Market|null): Promise<PeriodMetrics> {
  const db = createAdminClient();
  const empty:MarketPeriod={rows:[], revenueDays:0,purchaseDays:0};
  const results = await Promise.allSettled([!market||market==="ozon"?ozonPeriod(db, from, to):empty, !market||market==="wildberries"?wbPeriod(db, from, to):empty, !market||market==="yandex_market"?yandexPeriod(db, from, to):empty]);
  const reports = results.map((result, index): MarketPeriod => {
    if (result.status === "fulfilled") return result.value;
    console.error("[SKU LIST PERIOD]", index, result.reason);
    return { rows: [], revenueDays: 0, purchaseDays: 0, unavailable: true };
  });
  return { ozon: reports[0], wildberries: reports[1], yandex_market: reports[2] };
}
