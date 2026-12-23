import { createAdminClient } from "@/lib/supabase/admin";
import { getIntegrationSecret, getOzonCredentials } from "@/lib/integrations/secrets";
import { addPhotoUrls, photoUrls, yandexPhotoUrls, type CatalogPhotoMap } from "./catalog-photo-urls";

type Product = {master_code: string; offer_id: string | null; main_photo_url: string | null};
type Listing = {master_code: string; marketplace: string; external_id: string | number | null};
type YandexProduct = {master_code: string | null; offer_id: string; raw_data: unknown};
type OzonItem = {offer_id?: string; id?: string | number; primary_image?: unknown; images?: unknown};
type OzonPicture = {product_id?: string | number; primary_photo?: unknown; photo?: unknown};
type WbCard = {nmID?: number; photos?: {big?: string; c516x688?: string; c246x328?: string; square?: string; tm?: string}[]};
type WbPage = {cards?: WbCard[]; cursor?: {updatedAt?: string; nmID?: number; total?: number}};

const WB_CACHE_MS = 30 * 60 * 1000;
let wbCache: {until: number; photos: Map<string, string[]>} | undefined;
let wbInFlight: Promise<Map<string, string[]>> | undefined;
let wbRetryAfter = 0;
let ozonRetryAfter = 0;
const ozonCache = new Map<string, {until: number; urls: string[]}>();

async function postJson<T>(url: string, headers: Record<string, string>, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST", headers: {...headers, "Content-Type": "application/json"},
    body: JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json() as Promise<T>;
}

async function wbCatalog(): Promise<Map<string, string[]>> {
  if (wbCache && wbCache.until > Date.now()) return wbCache.photos;
  if (wbInFlight) return wbInFlight;
  if (wbRetryAfter > Date.now()) return wbCache?.photos ?? new Map();
  wbInFlight = (async () => {
    const result = new Map<string, string[]>();
    const token = await getIntegrationSecret("wb_read_token");
    if (!token) throw new Error("Нет токена WB");
    let cursor: {limit: number; updatedAt?: string; nmID?: number} = {limit: 100};
    const deadline = Date.now() + 25000;
    let complete = false;
    for (let page = 0; page < 60 && Date.now() < deadline; page++) {
      const data = await postJson<WbPage>("https://content-api.wildberries.ru/content/v2/get/cards/list",
        {Authorization: token}, {settings: {sort: {ascending: true}, filter: {withPhoto: -1}, cursor}});
      if (!Array.isArray(data.cards)) throw new Error("Некорректный каталог WB");
      for (const card of data.cards) {
        if (card.nmID == null) continue;
        const images = photoUrls((card.photos ?? []).flatMap(p => [p.big, p.c516x688, p.c246x328, p.square, p.tm]));
        if (images.length) result.set(String(card.nmID), images.slice(0, 12));
      }
      if (data.cards.length < 100 || (data.cursor?.total != null && data.cursor.total < 100)) {
        complete = true;
        break;
      }
      const next = data.cursor;
      if (!next?.updatedAt || next.nmID == null || (next.updatedAt === cursor.updatedAt && next.nmID === cursor.nmID)) break;
      cursor = {limit: 100, updatedAt: next.updatedAt, nmID: next.nmID};
    }
    // A partial catalog is useful, but should be retried sooner.
    wbCache = {until: Date.now() + (complete ? WB_CACHE_MS : 120000), photos: result};
    return result;
  })().catch(() => {
    wbRetryAfter = Date.now() + 120000;
    return wbCache?.photos ?? new Map<string, string[]>();
  }).finally(() => { wbInFlight = undefined; });
  return wbInFlight;
}

async function ozonCatalog(offers: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const pending = offers.filter(offer => {
    const cached = ozonCache.get(offer);
    if (!cached || cached.until <= Date.now()) return true;
    result.set(offer, cached.urls);
    return false;
  });
  if (!pending.length || ozonRetryAfter > Date.now()) return result;
  try {
    const {sellerClientId, sellerApiKey} = await getOzonCredentials();
    if (!sellerClientId || !sellerApiKey) return result;
    const headers = {"Client-Id": sellerClientId, "Api-Key": sellerApiKey};
    // Only the seller's confirmed offer IDs are sent to its catalog.
    for (let offset = 0; offset < pending.length && offset < 1000; offset += 100) {
      const batch = pending.slice(offset, offset + 100);
      const data = await postJson<{items?: OzonItem[]}>("https://api-seller.ozon.ru/v3/product/info/list",
        headers, {offer_id: batch});
      if (!Array.isArray(data.items)) throw new Error("Некорректный каталог Ozon");
      const allowed = new Set(batch);
      const missing = new Map<string, string>();
      for (const item of data.items) {
        const offer = item.offer_id;
        if (!offer || !allowed.has(offer)) continue;
        const urls = [...new Set([...photoUrls(item.primary_image), ...photoUrls(item.images)])];
        if (urls.length) result.set(offer, urls.slice(0, 12));
        else if (item.id != null) missing.set(String(item.id), offer);
      }
      if (missing.size) {
        try {
          const pictures = await postJson<{items?: OzonPicture[]}>("https://api-seller.ozon.ru/v2/product/pictures/info",
            headers, {product_id: [...missing.keys()]});
          for (const item of pictures.items ?? []) {
            const offer = missing.get(String(item.product_id));
            if (!offer) continue;
            const urls = [...new Set([...photoUrls(item.primary_photo), ...photoUrls(item.photo)])];
            if (urls.length) result.set(offer, urls.slice(0, 12));
          }
        } catch { /* WB and Yandex remain available independently. */ }
      }
      for (const offer of batch) {
        const urls = result.get(offer) ?? [];
        ozonCache.set(offer, {until: Date.now() + (urls.length ? WB_CACHE_MS : 120000), urls});
      }
    }
    if (ozonCache.size > 20000) ozonCache.clear();
  } catch {
    ozonRetryAfter = Date.now() + 120000;
  }
  return result;
}

function uniqueOfferOwners(rows: {code: string; offer: string}[]) {
  const owners = new Map<string, Set<string>>();
  for (const row of rows) {
    const set = owners.get(row.offer) ?? new Set<string>();
    set.add(row.code);
    owners.set(row.offer, set);
  }
  return owners;
}

export async function readCatalogPhotos(codes: string[]): Promise<CatalogPhotoMap> {
  const result: CatalogPhotoMap = Object.create(null);
  const admin = createAdminClient();
  const allowed = new Set(codes);
  // All reads use exact ENOT mappings; no similarity matching or invented CDN URLs.
  const [productQuery, listingQuery, yandexQuery] = await Promise.all([
    admin.from("products").select("master_code,offer_id,main_photo_url").in("master_code", codes).limit(1000),
    admin.from("marketplace_listings").select("master_code,marketplace,external_id")
      .in("master_code", codes).eq("account_key", "main").eq("is_active", true).limit(1000),
    admin.from("yandex_products").select("master_code,offer_id,raw_data").in("master_code", codes).eq("is_active", true).limit(1000),
  ]);
  if (productQuery.error && listingQuery.error && yandexQuery.error) throw new Error("Справочники фотографий недоступны");
  const products = (productQuery.data ?? []) as Product[];
  const listings = (listingQuery.data ?? []) as Listing[];
  const yandex = (yandexQuery.data ?? []) as YandexProduct[];
  for (const row of products) {
    if (allowed.has(row.master_code)) addPhotoUrls(result, row.master_code, row.main_photo_url);
  }
  for (const row of yandex) {
    if (row.master_code && allowed.has(row.master_code)) addPhotoUrls(result, row.master_code, yandexPhotoUrls(row.raw_data));
  }

  const yandexLinks = listings.filter(row => row.marketplace === "yandex_market" && row.external_id != null && allowed.has(row.master_code));
  if (yandexLinks.length) {
    const owners = uniqueOfferOwners(yandexLinks.map(row => ({code: row.master_code, offer: String(row.external_id)})));
    const mapped = await admin.from("yandex_products").select("master_code,offer_id,raw_data")
      .in("offer_id", [...owners.keys()]).eq("is_active", true).limit(1000);
    for (const row of (mapped.data ?? []) as YandexProduct[]) {
      const codes = owners.get(row.offer_id);
      if (codes?.size !== 1) continue;
      const code = [...codes][0];
      if (!row.master_code || row.master_code === code) addPhotoUrls(result, code, yandexPhotoUrls(row.raw_data));
    }
  }
  const ozonLinks = [
    ...products.flatMap(row => row.offer_id && allowed.has(row.master_code) ? [{code: row.master_code, offer: row.offer_id}] : []),
    ...listings.flatMap(row => row.marketplace === "ozon" && row.external_id != null && allowed.has(row.master_code)
      ? [{code: row.master_code, offer: String(row.external_id)}] : []),
  ];
  const ozonOwners = uniqueOfferOwners(ozonLinks);
  const wbLinks = listings.filter(row => row.marketplace === "wildberries" && row.external_id != null && allowed.has(row.master_code));
  const wbOwners = uniqueOfferOwners(wbLinks.map(row => ({code: row.master_code, offer: String(row.external_id)})));
  const [ozon, wb] = await Promise.all([
    ozonOwners.size ? ozonCatalog([...ozonOwners.keys()]) : Promise.resolve(new Map<string, string[]>()),
    wbOwners.size ? wbCatalog() : Promise.resolve(new Map<string, string[]>()),
  ]);
  for (const [offer, owners] of ozonOwners) {
    if (owners.size === 1) addPhotoUrls(result, [...owners][0], ozon.get(offer));
  }
  for (const [id, owners] of wbOwners) {
    if (owners.size === 1) addPhotoUrls(result, [...owners][0], wb.get(id));
  }
  return result;
}

/** Resolve a restricted user's card on the server. No arbitrary ENOT queries or other card IDs. */
export async function addLinkedProductPhotos(market: string, keys: string[], photos: CatalogPhotoMap) {
  const {data, error} = await createAdminClient().rpc("sku_list_live_catalog");
  if (error || !Array.isArray(data)) return;
  const allowed = new Set(keys);
  const products = new Map<string, string>();
  for (const card of data) {
    const key = market + ":" + card.item;
    if (card.marketplace === market && card.enot && allowed.has(key)) products.set(key, card.enot);
  }
  if (!products.size) return;
  const linked = await readCatalogPhotos([...new Set(products.values())]);
  for (const [key, code] of products) addPhotoUrls(photos, key, linked[code]);
}

/** Use each marketplace's exact catalog ID even when it has no linked ENOT. */
export async function readCatalogCardPhotos(keys: string[]): Promise<CatalogPhotoMap> {
  const result: CatalogPhotoMap = Object.create(null);
  const markets = new Map<string, string[]>();
  for (const key of keys) {
    const separator = key.indexOf(":");
    const market = key.slice(0, separator);
    const id = key.slice(separator + 1);
    const ids = markets.get(market) ?? [];
    ids.push(id);
    markets.set(market, ids);
  }
  const ozonIds = markets.get("ozon") ?? [];
  const wbIds = markets.get("wildberries") ?? [];
  const yandexIds = markets.get("yandex_market") ?? [];
  const [ozon, wb, yandex] = await Promise.all([
    ozonIds.length ? ozonCatalog(ozonIds) : null,
    wbIds.length ? wbCatalog() : null,
    yandexIds.length ? createAdminClient().from("yandex_products")
      .select("offer_id,raw_data").in("offer_id", yandexIds) : null,
  ]);
  for (const id of ozonIds) addPhotoUrls(result, "ozon:" + id, ozon?.get(id));
  for (const id of wbIds) addPhotoUrls(result, "wildberries:" + id, wb?.get(id));
  for (const row of yandex?.data ?? []) addPhotoUrls(result, "yandex_market:" + row.offer_id, yandexPhotoUrls(row.raw_data));
  return result;
}
