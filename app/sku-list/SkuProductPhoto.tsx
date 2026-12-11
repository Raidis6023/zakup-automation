"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { addPhotoUrls, type CatalogPhotoMap } from "@/lib/products/catalog-photo-urls";

export function useSkuCatalogPhotos() {
  const [extra, setExtra] = useState<CatalogPhotoMap>({});
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [finished, setFinished] = useState<Set<string>>(new Set());
  const enqueue = useRef<(items: string[]) => void>(() => {});

  useEffect(() => {
    const controller = new AbortController();
    const requested = new Set<string>();
    const pending: string[] = [];
    let running = false;
    let timer: number | undefined;
    async function load() {
      if (running) return;
      running = true;
      while (pending.length && !controller.signal.aborted) {
        const items = pending.splice(0, 80);
        try {
          const response = await fetch("/api/sku-list/photos", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items }),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error("Не удалось получить фотографии");
          const data = await response.json() as { photos?: CatalogPhotoMap };
          if (controller.signal.aborted) return;
          setExtra(previous => {
            const next = { ...previous };
            for (const item of items) {
              if (data.photos && Object.hasOwn(data.photos, item)) addPhotoUrls(next, item, data.photos[item]);
            }
            return next;
          });
        } catch {
          if (controller.signal.aborted) return;
        }
        setFinished(previous => new Set([...previous, ...items]));
      }
      running = false;
    }
    enqueue.current = items => {
      for (const item of items) {
        if (requested.has(item)) continue;
        requested.add(item);
        pending.push(item);
      }
      if (pending.length && !running && timer === undefined) {
        timer = window.setTimeout(() => {
          timer = undefined;
          void load();
        }, 30);
      }
    };
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      enqueue.current = () => {};
    };
  }, []);

  return {
    photos: extra,
    failed,
    finished,
    requestPhotos: useCallback((items: string[]) => enqueue.current(items), []),
    markFailed: useCallback((url: string) => {
      setFailed(previous => previous.has(url) ? previous : new Set([...previous, url]));
    }, []),
  };
}

export default function SkuProductPhoto({ urls, pending, large = false, onExhausted, onFail }: {
  urls: string[];
  pending: boolean;
  large?: boolean;
  onExhausted: () => void;
  onFail: (url: string) => void;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const url = urls[0];
  useEffect(() => {
    if (url || !pending || !slot.current) return;
    if (large || typeof IntersectionObserver === "undefined") {
      onExhausted();
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        onExhausted();
      }
    }, { rootMargin: "180px" });
    observer.observe(slot.current);
    return () => observer.disconnect();
  }, [large, onExhausted, pending, url]);

  const ready = Boolean(url && loaded === url);
  const status = url || pending ? "Загрузка фотографии" : "Фото отсутствует в доступных источниках";
  return <span ref={slot} className={"sku-product-photo" + (large ? " sku-product-photo--large" : "")}
    title={ready ? undefined : status} aria-label={ready ? undefined : status}>
    {!ready && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="2" />
      <path d="m5 17 5-5 3 3 3-3 3 4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>}
    {url && <img key={url} src={url} alt="" loading={large ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer"
      data-ready={ready} onLoad={() => setLoaded(url)} onError={() => onFail(url)} />}
  </span>;
}
