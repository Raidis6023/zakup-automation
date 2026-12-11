export type CatalogPhotoMap = Record<string, string[]>;

export function photoUrls(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  const result: string[] = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    try {
      const url = new URL(item.trim());
      if (url.protocol === "https:" && !url.username && !url.password && !result.includes(url.href)) {
        result.push(url.href);
      }
    } catch { /* An empty or malformed source is not a photo. */ }
  }
  return result;
}

export function addPhotoUrls(map: CatalogPhotoMap, code: string, value: unknown) {
  const next = [...new Set([...(Object.hasOwn(map, code) ? map[code] : []), ...photoUrls(value)])].slice(0, 12);
  if (next.length) Object.defineProperty(map, code, {value: next, enumerable: true, writable: true, configurable: true});
}

export function yandexPhotoUrls(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const offer = (raw as {offer?: {pictures?: unknown; mediaFiles?: {pictures?: unknown}}}).offer;
  if (!offer) return [];
  const media = Array.isArray(offer.mediaFiles?.pictures) ? offer.mediaFiles.pictures : [];
  return [...new Set([
    ...photoUrls(offer.pictures),
    ...photoUrls(media.map(item => typeof item === "object" && item !== null ? (item as {url?: unknown}).url : item)),
  ])];
}
