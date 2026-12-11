"use client";

import { useEffect, useRef, useState } from "react";
import { addPhotoUrls, type CatalogPhotoMap } from "@/lib/products/catalog-photo-urls";

const emptyUrls: string[] = [];

export function useSkuCatalogPhotos(initial: CatalogPhotoMap, codes: string[]) {
  const [extra, setExtra] = useState<CatalogPhotoMap>({});
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const [finished, setFinished] = useState<Set<string>>(new Set());
  const attempted = useRef(new Set<string>());

  useEffect(() => {
    const controller = new AbortController();
    const pending = codes.filter(code => !attempted.current.has(code) &&
      (broken.has(code) || !Object.hasOwn(initial, code) || !initial[code].length));
    async function load() {
      for (let offset = 0; offset < pending.length && !controller.signal.aborted; offset += 80) {
        const batch = pending.slice(offset, offset + 80);
        try {
          const response = await fetch("/api/sku-list/photos", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({codes: batch}),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error("Не удалось получить фотографии");
          const data = await response.json() as {photos?: CatalogPhotoMap};
          if (controller.signal.aborted) return;
          setExtra(previous => {
            const next = {...previous};
            for (const code of batch) {
              if (data.photos && Object.hasOwn(data.photos, code)) addPhotoUrls(next, code, data.photos[code]);
            }
            return next;
          });
        } catch {
          if (controller.signal.aborted) return;
        }
        if (controller.signal.aborted) return;
        batch.forEach(code => attempted.current.add(code));
        setFinished(previous => new Set([...previous, ...batch]));
      }
    }
    void load();
    return () => controller.abort();
  }, [codes, initial, broken]);

  function urlsFor(code: string | null): string[] {
    if (!code) return emptyUrls;
    const saved = Object.hasOwn(initial, code) ? initial[code] : emptyUrls;
    const found = Object.hasOwn(extra, code) ? extra[code] : emptyUrls;
    return [...new Set([...saved, ...found])];
  }

  return {
    urlsFor,
    retryPhoto: (code: string | null) => {
      if (!code || attempted.current.has(code)) return;
      setBroken(previous => previous.has(code) ? previous : new Set([...previous, code]));
    },
    pendingPhoto: (code: string | null) => Boolean(code && !finished.has(code) &&
      (broken.has(code) || !Object.hasOwn(initial, code) || !initial[code].length)),
  };
}

export default function SkuProductPhoto({ urls, pending, large = false, onExhausted }: {
  urls: string[];
  pending: boolean;
  large?: boolean;
  onExhausted: () => void;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const url = urls.find(value => !failed.includes(value));
  const status = pending ? "Загрузка фотографии" : "Фото отсутствует в доступных источниках";
  return <span className={"sku-product-photo" + (large ? " sku-product-photo--large" : "")}
    title={url ? undefined : status} aria-label={url ? undefined : status}>
    {url ? <img key={url} src={url} alt="" loading={large ? "eager" : "lazy"} referrerPolicy="no-referrer"
      onError={() => {
        setFailed(previous => previous.includes(url) ? previous : [...previous, url]);
        if (urls.every(candidate => candidate === url || failed.includes(candidate))) onExhausted();
      }} /> :
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="2" />
        <path d="m5 17 5-5 3 3 3-3 3 4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>}
  </span>;
}
