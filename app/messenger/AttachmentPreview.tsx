"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { createClient } from "@/lib/supabase/client";
import { bucket } from "./attachment";
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;

function attachmentKind(name: string) {
  if (/\.(?:avif|gif|jpe?g|png|webp)$/i.test(name)) return "photo";
  if (/\.(?:mp4|webm|mov|m4v|ogv)$/i.test(name)) return "video";
  return "file";
}

const labels = { photo: "Фото", video: "Видео", file: "Файл" };
const size = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

function formatSize(bytes: number) {
  if (bytes < 1024) return size.format(bytes) + " Б";
  if (bytes < 1024 ** 2) return size.format(bytes / 1024) + " КБ";
  return size.format(bytes / 1024 ** 2) + " МБ";
}

export function LocalAttachment({ file, icon, compact = false, onRemove }: {
  file: File; icon: ReactNode; compact?: boolean; onRemove?: () => void;
}) {
  const kind = attachmentKind(file.name);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (kind !== "photo") return;
    const url = URL.createObjectURL(file);
    const frame = requestAnimationFrame(() => setPreview({ file, url }));
    return () => { cancelAnimationFrame(frame); URL.revokeObjectURL(url); };
  }, [file, kind]);

  return <div className={compact ? styles.draftAttachment : styles.localAttachment}>
    {preview?.file === file
      // eslint-disable-next-line @next/next/no-img-element
      ? <img src={preview.url} alt={compact ? "" : file.name} onError={() => setPreview(null)} />
      : <span className={styles.fileGlyph}>{icon}</span>}
    {(compact || preview?.file !== file) && <span className={styles.fileDetails}>
      <strong title={file.name}>{file.name}</strong>
      <span>{labels[kind]} · {formatSize(file.size)}</span>
    </span>}
    {onRemove && <button type="button" className={styles.removeAttachment} onClick={onRemove} aria-label="Убрать вложение">×</button>}
  </div>;
}

export function ChatAttachment({ fileName, path, client, inline, icon, downloading, disabled, onDownload }: {
  fileName: string; path: string; client: Client; inline: boolean; icon: ReactNode;
  downloading: boolean; disabled: boolean; onDownload: () => void;
}) {
  const kind = attachmentKind(fileName);
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [videoRequested, setVideoRequested] = useState(false);
  const [media, setMedia] = useState<{ url: string | null } | null>(null);
  const shouldSign = inline && (kind === "photo" ? visible : kind === "video" && videoRequested);

  useEffect(() => {
    if (!inline || kind !== "photo" || !container.current) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: "160px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [inline, kind]);

  useEffect(() => {
    if (!shouldSign) return;
    let active = true;
    const expiresIn = kind === "video" ? 3600 : 300;
    void client.storage.from(bucket).createSignedUrl(path, expiresIn).then(
      ({ data }) => { if (active) setMedia({ url: data?.signedUrl ?? null }); },
      () => { if (active) setMedia({ url: null }); },
    );
    return () => { active = false; };
  }, [client, kind, path, shouldSign]);

  return <div ref={container} className={styles.chatAttachment}>
    {inline && kind === "photo" && media?.url !== null && <div className={styles.mediaPhoto}>
      {media?.url
        // Private signed URLs are shown in the browser's image context.
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={media.url} alt={fileName} decoding="async" onError={() => setMedia({ url: null })} />
        : <span aria-hidden="true">{icon}</span>}
    </div>}
    {inline && kind === "video" && media?.url !== null && <div className={styles.videoFrame}>
      {media?.url
        ? <video src={media.url} controls playsInline preload="metadata"
            aria-label={fileName} onError={() => setMedia({ url: null })} />
        : videoRequested ? <span role="status">Открываем видео…</span>
        : <button type="button" className={styles.videoOpen} onClick={() => setVideoRequested(true)}>
            <span aria-hidden="true">▶</span> Открыть видео
          </button>}
    </div>}
    <button type="button" className={styles.fileCard} onClick={onDownload} disabled={disabled}
      aria-label={"Скачать " + fileName} title={fileName}>
      <span className={styles.fileGlyph}>{icon}</span>
      <span className={styles.fileDetails}><strong>{fileName}</strong>
        <span>{downloading ? "Скачивание…" : labels[kind] + " · Скачать"}</span>
      </span>
    </button>
  </div>;
}
