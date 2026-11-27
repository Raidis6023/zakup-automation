import "server-only";
import { getIntegrationSecret, getOzonCredentials } from "@/lib/integrations/secrets";
import { parseTimestamp, shiftDay, type Market } from "@/lib/order-heatmap";
import { createAdminClient } from "@/lib/supabase/admin";
import { noteSellerLimit, reserveSellerSlot } from "./ozon-seller-limits";

type Query = {
  market: Market;
  article: string;
  from: string;
  to: string;
  start: number;
  end: number;
  signal: AbortSignal;
};

type Product = { offer_id?: string; sku?: number };
type Posting = { order_id?: number; posting_number?: string; created_at?: string; products?: Product[] };
type PostingPage = { postings?: Posting[]; cursor?: string; has_next?: boolean };
const tooLarge = "Слишком много заказов за период. Выберите более короткий период.";

function record(orders: Map<string, number>, id: unknown, value: unknown, moscow = false) {
  const time = parseTimestamp(value, moscow);
  if (!id || !Number.isFinite(time)) {
    throw new Error("Источник вернул заказ без номера или точного времени.");
  }
  const key = String(id);
  orders.set(key, Math.min(time, orders.get(key) ?? Infinity));
}

async function readWb(q: Query) {
  const db = createAdminClient();
  const orders = new Map<string, number>();
  const nmId = Number(q.article);
  const numeric = /^\d+$/.test(q.article) && Number.isSafeInteger(nmId) && nmId > 0;
  for (let offset = 0; offset < 50_000; offset += 1000) {
    const rows = db.from("wb_orders").select("srid,order_date,source_date:raw->>date")
      .gte("order_date", new Date(q.start - 86_400_000).toISOString())
      .lt("order_date", new Date(q.end + 86_400_000).toISOString())
      .order("srid").range(offset, offset + 999).abortSignal(q.signal);
    const { data, error } = await (numeric ? rows.eq("nm_id", nmId) : rows.eq("supplier_article", q.article));
    if (error) throw new Error("Не удалось прочитать сохранённые заказы Wildberries.");
    for (const row of data ?? []) record(orders, row.srid, row.source_date ?? row.order_date, true);
    if (!data || data.length < 1000) return orders;
  }
  throw new Error(tooLarge);
}

async function readOzon(q: Query) {
  const { sellerClientId, sellerApiKey } = await getOzonCredentials();
  if (!sellerClientId || !sellerApiKey) throw new Error("В «ПАНДЕ» отсутствуют ключи Ozon.");
  const dateFilter = { since: new Date(q.start).toISOString(), to: new Date(q.end - 1).toISOString() };

  async function post(path: string, body: object) {
    q.signal.throwIfAborted();
    await reserveSellerSlot(path);
    q.signal.throwIfAborted();
    const response = await fetch("https://api-seller.ozon.ru" + path, {
      method: "POST", cache: "no-store", signal: q.signal,
      headers: { "Client-Id": sellerClientId!, "Api-Key": sellerApiKey!, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status === 429) {
      noteSellerLimit(path, response);
      throw new Error("Ozon ограничил частоту запросов. Попробуйте позже.");
    }
    if (!response.ok) throw new Error("Ozon вернул HTTP " + response.status + ".");
    return response.json();
  }

  async function list(path: string, fbs: boolean) {
    const orders = new Map<string, number>();
    const matched = new Set<string>();
    const cursors = new Set<string>();
    let cursor = "";
    for (let page = 0; page < 150; page++) {
      const raw = await post(path, {
        cursor, filter: dateFilter, limit: 100, sort_dir: fbs ? "ASC" : "asc",
        with: { analytics_data: false, financial_data: false },
      }) as PostingPage & { result?: PostingPage };
      const packet = Array.isArray(raw.postings) ? raw : raw.result;
      if (!packet || !Array.isArray(packet.postings) || typeof packet.has_next !== "boolean") {
        throw new Error("Ozon вернул неизвестный формат списка отправлений.");
      }
      for (const posting of packet.postings) {
        if (!Array.isArray(posting.products)) throw new Error("Ozon не вернул состав отправления.");
        if (!posting.products.some(p => p.offer_id === q.article || String(p.sku) === q.article)) continue;
        if (posting.posting_number && matched.has(posting.posting_number)) continue;
        if (posting.posting_number) matched.add(posting.posting_number);
        const detail = !posting.created_at && posting.posting_number
          ? (await post(fbs ? "/v3/posting/fbs/get" : "/v2/posting/fbo/get", {
              posting_number: posting.posting_number,
            })).result as Posting | undefined
          : posting;
        record(orders, posting.order_id, detail?.created_at);
      }
      if (!packet.has_next) return orders;
      if (!packet.cursor || cursors.has(packet.cursor)) throw new Error("Ozon не вернул следующий курсор.");
      cursor = packet.cursor;
      cursors.add(cursor);
    }
    throw new Error(tooLarge);
  }

  const [fbo, fbs] = await Promise.all([
    list("/v3/posting/fbo/list", false),
    list("/v4/posting/fbs/list", true),
  ]);
  for (const [id, time] of fbs) fbo.set(id, Math.min(time, fbo.get(id) ?? Infinity));
  return fbo;
}

async function readYandex(q: Query) {
  const [fullKey, readKey, campaign] = await Promise.all([
    getIntegrationSecret("yandex_api_key_full"), getIntegrationSecret("yandex_api_key"),
    getIntegrationSecret("yandex_campaign_id"),
  ]);
  const key = fullKey || readKey;
  if (!key || !campaign || !/^\d+$/.test(campaign)) throw new Error("В «ПАНДЕ» отсутствуют настройки Яндекс Маркета.");
  async function request(path: string, body?: object) {
    const response = await fetch("https://api.partner.market.yandex.ru" + path, {
      cache: "no-store", signal: q.signal, method: body ? "POST" : "GET",
      headers: { "Api-Key": key!, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error("Яндекс Маркет вернул HTTP " + response.status + ".");
    return response.json();
  }
  const store = await request("/v2/campaigns/" + campaign);
  const business = store.campaign?.business?.id;
  if (!Number.isSafeInteger(business) || business <= 0) throw new Error("Яндекс Маркет не вернул ID бизнеса.");
  const orders = new Map<string, number>();
  const cursors = new Set<string>();
  // Ask for the neighboring dates as well, then apply exact hour boundaries locally.
  const from = shiftDay(q.from, -1);
  const end = shiftDay(q.to, 2);
  let pages = 0;
  for (let day = from; day < end;) {
    const to = [shiftDay(day, 28), end].sort()[0];
    let cursor = "";
    do {
      if (++pages > 150) throw new Error(tooLarge);
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("pageToken", cursor);
      const packet = await request("/v1/businesses/" + business + "/orders?" + query, {
        campaignIds: [Number(campaign)], fake: false,
        dates: { creationDateFrom: day, creationDateTo: to },
      }) as { orders?: { orderId: number; creationDate: string; fake?: boolean; items?: { offerId: string }[] }[];
        paging?: { nextPageToken?: string } };
      if (!Array.isArray(packet.orders)) throw new Error("Яндекс Маркет вернул неизвестный формат заказов.");
      for (const order of packet.orders) {
        if (!order.fake && order.items?.some(item => item.offerId === q.article)) {
          record(orders, order.orderId, order.creationDate);
        }
      }
      cursor = packet.paging?.nextPageToken ?? "";
      if (cursor) {
        if (cursors.has(cursor)) throw new Error("Яндекс Маркет повторил курсор.");
        cursors.add(cursor);
      }
    } while (cursor);
    day = to;
  }
  return orders;
}

export function readHourlyOrders(query: Query) {
  switch (query.market) {
    case "ozon": return readOzon(query);
    case "wildberries": return readWb(query);
    case "yandex-market": return readYandex(query);
  }
}
