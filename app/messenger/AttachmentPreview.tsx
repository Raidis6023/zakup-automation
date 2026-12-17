"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { createClient } from "@/lib/supabase/client";
import { attachmentKind, bucket, chatAttachmentKind } from "./attachment";
import {Modal} from './Hub';
import {DocumentPreview} from './DocumentPreview';
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;

const size = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

function formatSize(bytes: number) {
  if (bytes < 1024) return size.format(bytes) + " Б";
  if (bytes < 1024 ** 2) return size.format(bytes / 1024) + " КБ";
  return size.format(bytes / 1024 ** 2) + " МБ";
}

export function LocalAttachment({ file, asDocument, icon, compact = false, onRemove }: {
  file: File; asDocument?: boolean; icon: ReactNode; compact?: boolean; onRemove?: () => void;
}) {
  const kind = asDocument ? "file" : attachmentKind(file.name);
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
      <span>{formatSize(file.size)}</span>
    </span>}
    {onRemove && <button type="button" className={styles.removeAttachment} onClick={onRemove} aria-label="Убрать вложение">×</button>}
  </div>;
}

export function ChatAttachment({ fileName, path, client, inline, asDocument, icon, downloading, disabled, onDownload,
  fileSize, photoMeta }: {
  fileName: string; path: string; client: Client; inline: boolean; asDocument?: boolean; icon: ReactNode;
  downloading: boolean; disabled: boolean; onDownload: () => void;
  fileSize?: number | null; photoMeta?: ReactNode;
}) {
  const kind = chatAttachmentKind(fileName, path, asDocument);
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [preview,open]=useState(false),[zoom,Z]=useState(1);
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

  if (inline && kind === "photo") {
    return <div ref={container} className={styles.mediaPhoto}>
      {media?.url
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={media.url} alt={fileName} decoding="async" onError={() => setMedia({ url: null })} />
        : <span className={styles.photoPlaceholder} role={media ? "status" : undefined}>
            {icon}{media ? "Фото недоступно" : null}
          </span>}
      {media?.url&&<><button type="button" className={styles.zoomPhoto} aria-label={"Увеличить "+fileName} onClick={()=>open(true)}/>
        {preview&&<Modal title={fileName} wide close={()=>{open(false);Z(1)}}>
          <div className={styles.zoomArea}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={media.url} alt={fileName} style={{width:(zoom*100)+"%"}}/>
          </div>
          <div className={styles.tools}><button type="button" disabled={zoom<=1} onClick={()=>Z(zoom-.5)}>−</button>{zoom*100}%<button type="button" disabled={zoom>=4} onClick={()=>Z(zoom+.5)}>+</button><button type="button" onClick={onDownload}>Скачать</button></div>
        </Modal>}
      </>}
      {photoMeta && <div className={styles.photoMeta}>{photoMeta}</div>}
    </div>;
  }

  return <div className={styles.chatAttachment}>
    {inline && kind === "video" && media?.url !== null && <div className={styles.videoFrame}>
      {media?.url
        ? <video src={media.url} controls playsInline preload="metadata"
            aria-label={fileName} onError={() => setMedia({ url: null })} />
        : videoRequested ? <span role="status">Открываем видео…</span>
        : <button type="button" className={styles.videoOpen} onClick={() => setVideoRequested(true)}>
            <span aria-hidden="true">▶</span> Открыть видео
          </button>}
    </div>}
    {!!fileSize&&fileSize<=10*1024*1024&&/\.(pdf|docx|xlsx?)$/i.test(fileName)&&<button type="button" className={styles.branch} onClick={()=>open(true)}>Предпросмотр</button>}
    {preview&&<DocumentPreview name={fileName} path={path} client={client} close={()=>open(false)} download={onDownload}/>}
    <button type="button" className={styles.fileCard} onClick={onDownload} disabled={disabled}
      aria-label={"Скачать " + fileName} title={fileName}>
      <span className={styles.fileGlyph}>{icon}</span>
      <span className={styles.fileDetails}><strong>{fileName}</strong>
        <span className={styles.fileMeta}>
          <span>{downloading ? "Скачивание…" : "Скачать"}</span>
          {fileSize != null && <span> · {formatSize(fileSize)}</span>}
        </span>
      </span>
    </button>
  </div>;
}
