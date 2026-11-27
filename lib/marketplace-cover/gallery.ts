import "server-only";
import { getIntegrationSecret, getOzonCredentials } from "@/lib/integrations/secrets";

export const markets = ["ozon", "wildberries", "yandex-market"] as const;
export type Market = typeof markets[number];

export type Gallery = {
  account: string;
  id: string;
  photos: string[];
  video?: string;
  color?: string;
};

async function secret(name: Parameters<typeof getIntegrationSecret>[0]) {
  const value = await getIntegrationSecret(name);
  if (!value) throw new Error("Для площадки не настроен ключ доступа.");
  return value;
}

async function request<T>(url: string, headers: Record<string, string>, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) throw new Error(`Площадка вернула HTTP ${response.status}.`);
  return response.json();
}

async function ozon() {
  const { sellerClientId, sellerApiKey } = await getOzonCredentials();
  if (!sellerClientId || !sellerApiKey) throw new Error("Для Ozon не настроены ключи доступа.");
  return { account: sellerClientId, headers: { "Client-Id": sellerClientId, "Api-Key": sellerApiKey } };
}

let wbAccount: { token: string; sid: string; until: number } | undefined;

async function wbContentToken() {
  const token = process.env.WB_CONTENT_TOKEN?.trim() || await secret("wb_read_token");
  let scopes: number;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    scopes = payload.s;
    if (!Number.isSafeInteger(scopes) || scopes < 0) throw new Error();
  } catch {
    throw new Error("Не удалось прочитать права сохранённого токена Wildberries.");
  }
  if (!(scopes & 2)) throw new Error("У сохранённого токена WB отсутствует категория «Контент».");
  if (scopes & (1 << 30)) throw new Error("Токен WB работает в режиме «Только чтение». Для смены фото нужно право записи.");
  return token;
}

export async function checkWbCoverAccess() {
  const token = await wbContentToken();
  await request("https://content-api.wildberries.ru/ping", { Authorization: token });
}

async function wb() {
  const token = await wbContentToken();
  const headers = { Authorization: token };
  if (wbAccount?.token === token && wbAccount.until > Date.now()) {
    return { account: wbAccount.sid, headers };
  }
  const seller = await request<{ sid?: string }>("https://common-api.wildberries.ru/api/v1/seller-info", headers);
  if (!seller.sid) throw new Error("Не удалось определить кабинет Wildberries.");
  wbAccount = { token, sid: seller.sid, until: Date.now() + 300_000 };
  return { account: seller.sid, headers };
}

async function yandex() {
  const key = await getIntegrationSecret("yandex_api_key_full") ?? await secret("yandex_api_key");
  const campaign = await secret("yandex_campaign_id");
  const headers = { "Api-Key": key };
  const data = await request<{ campaign?: { business?: { id: number } } }>(
    "https://api.partner.market.yandex.ru/v2/campaigns/" + encodeURIComponent(campaign), headers,
  );
  const account = data.campaign?.business?.id;
  if (!account) throw new Error("Не удалось определить кабинет Яндекс Маркета.");
  return { account: String(account), headers };
}

async function connection(market: Market): Promise<{ account: string; headers: Record<string, string> }> {
  if (market === "ozon") return ozon();
  if (market === "wildberries") return wb();
  return yandex();
}

export async function readGallery(market: Market, article: string): Promise<Gallery> {
  const { account, headers } = await connection(market);
  let gallery: Gallery | undefined;

  if (market === "ozon") {
    const data = await request<{ items?: {
      id: number; offer_id: string; primary_image?: string[]; images?: string[]; color_image?: string[];
    }[] }>("https://api-seller.ozon.ru/v3/product/info/list", headers, { offer_id: [article] });
    const card = data.items?.find(item => item.offer_id === article);
    const primary = card?.primary_image?.[0];
    if (card && primary && Array.isArray(card.images)) {
      gallery = { account, id: String(card.id), photos: [primary, ...card.images.filter(url => url !== primary)], color: card.color_image?.[0] };
    }
  } else if (market === "wildberries") {
    const data = await request<{ cards?: {
      nmID: number; photos?: { big: string }[]; video?: string;
    }[] }>("https://content-api.wildberries.ru/content/v2/get/cards/list", headers, {
      settings: { cursor: { limit: 100 }, filter: { textSearch: article, withPhoto: 1 } },
    });
    const card = data.cards?.find(item => String(item.nmID) === article);
    if (card?.photos?.length) {
      gallery = { account, id: article, photos: card.photos.map(photo => photo.big), video: card.video };
    }
  } else {
    const data = await request<{ result?: { offerMappings?: { offer?: {
      offerId: string; mediaFiles?: { pictures?: { url: string; uploadState?: string }[] };
    } }[] } }>("https://api.partner.market.yandex.ru/v2/businesses/" + account + "/offer-mappings",
      headers, { offerIds: [article] });
    const offer = data.result?.offerMappings?.find(item => item.offer?.offerId === article)?.offer;
    const pictures = offer?.mediaFiles?.pictures;
    if (pictures?.length && pictures.every(photo => !photo.uploadState || photo.uploadState === "UPLOADED")) {
      gallery = { account, id: article, photos: pictures.map(photo => photo.url) };
    }
  }

  if (!gallery || !gallery.photos.length || gallery.photos.some(url => !/^https?:\/\//i.test(url))) {
    throw new Error("Не удалось получить действующее главное фото и галерею. Проверьте артикул и статус карточки.");
  }
  return gallery;
}

export async function publishGallery(market: Market, gallery: Gallery, cover: string) {
  const { account, headers } = await connection(market);
  if (account !== gallery.account) throw new Error("Подключён другой кабинет. Восстановите исходное подключение.");

  // The alternate replaces the main photo for its window. Other photos keep their order.
  const photos = cover === gallery.photos[0]
    ? gallery.photos
    : [cover, ...gallery.photos.slice(1).filter(photo => photo !== cover)];

  if (market === "ozon") {
    const data = await request<{ result?: { pictures?: { state?: string }[] } }>(
      "https://api-seller.ozon.ru/v1/product/pictures/import", headers,
      { product_id: Number(gallery.id), images: photos, ...(gallery.color ? { color_image: gallery.color } : {}) },
    );
    if (!data.result?.pictures?.length || data.result.pictures.some(photo => /fail|error|reject/i.test(photo.state ?? ""))) {
      throw new Error("Ozon не принял обновление фотографий.");
    }
  } else if (market === "wildberries") {
    const data = await request<{ error?: boolean }>(
      "https://content-api.wildberries.ru/content/v3/media/save", headers,
      { nmId: Number(gallery.id), data: gallery.video ? [...photos, gallery.video] : photos },
    );
    if (data.error !== false) throw new Error("Wildberries не принял обновление фотографий.");
  } else {
    const data = await request<{ status?: string; errors?: unknown[]; result?: { results?: { errors?: unknown[] }[] } }>(
      "https://api.partner.market.yandex.ru/v2/businesses/" + account + "/offer-mappings/update", headers,
      { offerMappings: [{ offer: { offerId: gallery.id, pictures: photos } }] },
    );
    if (data.status !== "OK" || data.errors?.length || data.result?.results?.some(item => item.errors?.length)) {
      throw new Error("Яндекс Маркет не принял обновление фотографий.");
    }
  }
}
