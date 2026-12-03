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
type Posting = { status?: string; cancelled_at?: string; cancellation?: { cancelled_at?: string }; order_id?: number; posting_number?: string; created_at?: string; products?: Product[] };
type PostingPage = { postings?: Posting[]; cursor?: string; has_next?: boolean };
function emptySeries() {
  return { orders: new Map<string, number>(), cancellations: new Map<string, number>(),
    undated: new Set<string>() };
}

function emptyResult() {
  return { overall: emptySeries(), selected: emptySeries() };
}

function cancel(series: ReturnType<typeof emptySeries>, id: unknown, date: unknown, moscow = false) {
  if (typeof date === "string" && !date.startsWith("0001-") && Number.isFinite(parseTimestamp(date, moscow))) {
    record(series.cancellations, id, date, moscow);
    series.undated.delete(String(id));
  } else if (id && !series.cancellations.has(String(id))) {
    series.undated.add(String(id));
  }
}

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
  const result = emptyResult();
  const nmId = Number(q.article);
  const numeric = /^\d+$/.test(q.article) && Number.isSafeInteger(nmId) && nmId > 0;
  const from = new Date(q.start - 86_400_000).toISOString();
  const to = new Date(q.end + 86_400_000).toISOString();
  async function load(onlyCancelled: boolean) {
    for (let offset = 0; offset < 50_000; offset += 1000) {
      const field = onlyCancelled ? "cancel_date" : "order_date";
      const query = db.from("wb_orders")
        .select("srid,nm_id,supplier_article,is_cancel,order_date,cancel_date,source_date:raw->>date,source_cancel:raw->>cancelDate")
        .gte(field, from).lt(field, to).order("srid").range(offset, offset + 999).abortSignal(q.signal);
      const { data, error } = await (onlyCancelled ? query.eq("is_cancel", true) : query);
      if (error) throw new Error("Не удалось прочитать сохранённые заказы Wildberries.");
      for (const row of data ?? []) {
        const matches = numeric ? Number(row.nm_id) === nmId : row.supplier_article === q.article;
        for (const series of matches ? [result.overall, result.selected] : [result.overall]) {
          if (!onlyCancelled) record(series.orders, row.srid, row.source_date ?? row.order_date, true);
          if (row.is_cancel) cancel(series, row.srid, row.source_cancel || row.cancel_date, true);
        }
      }
      if (!data || data.length < 1000) return;
    }
    throw new Error(tooLarge);
  }
  await load(false);
  await load(true);
  return result;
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
    const result = emptyResult();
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
        const matches = posting.products.some(p => p.offer_id === q.article || String(p.sku) === q.article);
        if (posting.posting_number && matched.has(posting.posting_number)) continue;
        if (posting.posting_number) matched.add(posting.posting_number);
        const detail = !posting.created_at && posting.posting_number
          ? (await post(fbs ? "/v3/posting/fbs/get" : "/v2/posting/fbo/get", {
              posting_number: posting.posting_number,
            })).result as Posting | undefined
          : posting;
        for (const series of matches ? [result.overall, result.selected] : [result.overall]) {
          record(series.orders, posting.order_id, posting.created_at ?? detail?.created_at);
          if (posting.status === "cancelled") {
            cancel(series, posting.posting_number ?? posting.order_id,
              posting.cancelled_at ?? posting.cancellation?.cancelled_at ?? detail?.cancelled_at ?? detail?.cancellation?.cancelled_at);
          }
        }
      }
      if (!packet.has_next) return result;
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
  for (const key of ["overall", "selected"] as const) {
    for (const [id, time] of fbs[key].orders) fbo[key].orders.set(id, Math.min(time, fbo[key].orders.get(id) ?? Infinity));
    for (const [id, time] of fbs[key].cancellations) {
      fbo[key].cancellations.set(id, Math.min(time, fbo[key].cancellations.get(id) ?? Infinity));
      fbo[key].undated.delete(id);
    }
    for (const id of fbs[key].undated) {
      if (!fbo[key].cancellations.has(id)) fbo[key].undated.add(id);
    }
  }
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
  const result = emptyResult();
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
        if (order.fake) continue;
        record(result.overall.orders, order.orderId, order.creationDate);
        if (order.items?.some(item => item.offerId === q.article)) {
          record(result.selected.orders, order.orderId, order.creationDate);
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
  const statuses = ["CANCELLED_BEFORE_PROCESSING", "CANCELLED_IN_DELIVERY", "CANCELLED_IN_PROCESSING"];
  for (let day = from; day < end;) {
    const next = [shiftDay(day, 28), end].sort()[0];
    const seen = new Set<string>();
    let cursor = "";
    do {
      if (++pages > 150) throw new Error(tooLarge);
      const query = new URLSearchParams({ limit: "200" });
      if (cursor) query.set("pageToken", cursor);
      const packet = await request("/v2/campaigns/" + campaign + "/stats/orders?" + query, {
        updateFrom: day, updateTo: shiftDay(next, -1), statuses,
      }) as { result?: { orders?: Array<{ id: number; status: string; statusUpdateDate?: string;
        fake?: boolean; items?: { shopSku: string }[]; initialItems?: { shopSku: string }[] }>;
        paging?: { nextPageToken?: string } } };
      if (!Array.isArray(packet.result?.orders)) throw new Error("Яндекс Маркет не вернул сведения об отменах.");
      for (const order of packet.result.orders) {
        if (order.fake || !statuses.includes(order.status)) continue;
        cancel(result.overall, order.id, order.statusUpdateDate, true);
        if ([...(order.items ?? []), ...(order.initialItems ?? [])].some(item => item.shopSku === q.article)) {
          cancel(result.selected, order.id, order.statusUpdateDate, true);
        }
      }
      cursor = packet.result.paging?.nextPageToken ?? "";
      if (cursor && seen.has(cursor)) throw new Error("Яндекс Маркет повторил курсор.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    day = next;
  }
  return result;
}

export function readHourlyOrders(query: Query) {
  switch (query.market) {
    case "ozon": return readOzon(query);
    case "wildberries": return readWb(query);
    case "yandex-market": return readYandex(query);
  }
}
