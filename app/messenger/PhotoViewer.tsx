"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { createClient } from "@/lib/supabase/client";
import { bucket, chatAttachmentKind } from "./attachment";
import s from "./messenger.module.css";

export type PhotoMessage = {
  id: number; sender_name: string; created_at: string;
  file_name: string | null; file_path: string | null; file_as_document?: boolean;
};
type Photo = PhotoMessage & {file_name: string; file_path: string};
type Client = ReturnType<typeof createClient>;
type Direction = "before" | "after";
const stamp = new Intl.DateTimeFormat("ru-RU", {dateStyle: "medium", timeStyle: "short"});
function constrain(image: HTMLImageElement, scale: number, x: number, y: number) {
  const bound = (value: number, size: number) => {
    const limit = size * (scale - 1) / 2;
    return Math.max(-limit, Math.min(limit, value));
  };
  return {scale, x: bound(x, image.offsetWidth), y: bound(y, image.offsetHeight)};
}
function isPhoto(m: PhotoMessage): m is Photo {
  return !!m.file_path && !!m.file_name && chatAttachmentKind(m.file_name, m.file_path, m.file_as_document) === "photo";
}

export function PhotoViewer({ client, chat, initial, messages, hasOlder, hasNewer, close, jump, download, downloading }: {
  client: Client; chat: string; initial: {id: number; url: string}; messages: PhotoMessage[];
  hasOlder: boolean; hasNewer: boolean; close: () => void; jump: (id: number) => void;
  download: (item: PhotoMessage) => void; downloading: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [id, select] = useState(initial.id);
  const [extra, setExtra] = useState<Photo[]>([]);
  const [end, setEnd] = useState({before: false, after: false});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const photos = [...new Map([...extra, ...messages.filter(isPhoto)].map(m => [m.id, m])).values()].sort((a,b) => a.id-b.id);
  const index = photos.findIndex(m => m.id === id);
  const current = photos[index];
  const previous = index > 0 || (hasOlder && !end.before);
  const next = index < photos.length-1 || (hasNewer && !end.after);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { request.current?.abort(); el.close(); };
  }, []);

  async function move(direction: Direction) {
    if (busy || !current || !(direction === "before" ? previous : next)) return;
    setError("");
    const older = direction === "before";
    const neighbor = photos[index + (older ? -1 : 1)];
    if (neighbor) return select(neighbor.id);
    // Read file pages independently so browsing images never moves the underlying conversation.
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    let cursor = id;
    try {
      while (!controller.signal.aborted) {
        const result = await client.rpc("workspace_messenger_hub", {
          p_op: "page", p_args: {chat, files: true, [direction]: cursor},
        }).abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (result.error) throw result.error;
        const page = result.data as {messages: PhotoMessage[]; has_older: boolean; has_newer: boolean};
        const batch = page.messages.sort((a,b) => older ? b.id-a.id : a.id-b.id);
        const found = batch.filter(isPhoto);
        const more = batch.length && (older ? page.has_older : page.has_newer);
        if (!more) setEnd(value => ({...value, [direction]: true}));
        if (found.length) {
          setExtra(items => [...items, ...found]);
          select(found[0].id);
          return;
        }
        if (!more || batch[batch.length-1].id === cursor) return;
        cursor = batch[batch.length-1].id;
      }
    } catch {
      if (!controller.signal.aborted) setError("Не удалось загрузить фотографии");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className={s.gallery} aria-label="Просмотр изображений" onCancel={close}
    onClick={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        void move(e.key === "ArrowLeft" ? "before" : "after");
      }
    }}>
    <button className={s.galleryClose} aria-label="Закрыть" onClick={close}>×</button>
    {current ? <>
      <ZoomImage key={id} photo={current} client={client} initialUrl={id === initial.id ? initial.url : undefined} close={close} />
      {([["before", previous], ["after", next]] as const).map(([dir, enabled]) => enabled &&
        <button key={dir} className={s.galleryArrow} data-direction={dir} disabled={busy}
          aria-label={dir === "before" ? "Предыдущее фото" : "Следующее фото"} onClick={() => void move(dir)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>)}
      {(error || busy) && <div className={s.galleryStatus} role="status">{error || "Загрузка…"}</div>}
      <div className={s.galleryBar}>
        <div><strong>{current.sender_name}</strong><time dateTime={current.created_at}>{stamp.format(new Date(current.created_at))}</time></div>
        <button onClick={() => {close(); jump(id);}}>Перейти к сообщению</button>
        <button disabled={downloading} onClick={() => download(current)}>Скачать</button>
      </div>
    </> : "Фото недоступно"}
  </dialog>;
}

function ZoomImage({photo, client, initialUrl, close}: {photo: Photo; client: Client; initialUrl?: string; close: () => void}) {
  const [url, setUrl] = useState<string | null | undefined>(initialUrl);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{x: number; y: number} | null>(null);
  const [view, setView] = useState({scale: 1, x: 0, y: 0});
  useEffect(() => {
    if (initialUrl) return;
    let active = true;
    void client.storage.from(bucket).createSignedUrl(photo.file_path, 300).then(
      ({data}) => { if (active) setUrl(data?.signedUrl ?? null); },
      () => { if (active) setUrl(null); });
    return () => { active = false; };
  }, [client, initialUrl, photo.file_path]);

  useEffect(() => {
    const el = stage.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const image = el.querySelector("img");
      if (!image || !e.deltaY) return;
      const rect = image.getBoundingClientRect();
      const dx = Math.min(rect.width, Math.max(0, e.clientX - rect.left)) - rect.width/2;
      const dy = Math.min(rect.height, Math.max(0, e.clientY - rect.top)) - rect.height/2;
      setView(old => {
        const scale = Math.max(1, Math.min(6, old.scale * (e.deltaY < 0 ? 1.2 : 1/1.2)));
        const delta = 1 - scale / old.scale;
        return constrain(image, scale, old.x + dx*delta, old.y + dy*delta);
      });
    }
    el.addEventListener("wheel", wheel, {passive:false});
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  return <div className={s.galleryStage} ref={stage} onClick={e => {if (e.target === e.currentTarget) close();}}>
    {url ? <img src={url} alt={photo.file_name} draggable={false} onError={() => setUrl(null)}
      style={{transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`, cursor:view.scale > 1 ? "grab" : "default"}}
      onDoubleClick={() => setView({scale:1,x:0,y:0})}
      onPointerDown={e => {
        if (view.scale <= 1) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {x:e.clientX-view.x, y:e.clientY-view.y};
      }}
      onPointerMove={e => {
        if (drag.current) setView(constrain(e.currentTarget, view.scale, e.clientX-drag.current.x, e.clientY-drag.current.y));
      }}
      onLostPointerCapture={() => {drag.current=null;}} /> : url === null ? "Фото недоступно" : "Загрузка…"}
  </div>;
}
