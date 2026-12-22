"use client";
import { useRef, useState } from "react";
import { bucket } from "./attachment";
import { hub, type Client } from "./Hub";
import s from "./messenger.module.css";

export function Voice({
  client,
  chat,
  id,
  path,
  listened,
  download,
}: {
  client: Client;
  chat: string;
  id: number;
  path: string;
  listened?: boolean;
  download: () => void;
}) {
  const [url, U] = useState(""),
    [error, E] = useState(false),
    [rate, R] = useState(1),
    [heard, H] = useState(listened);
  const el = useRef<HTMLAudioElement>(null);
  async function play() {
    E(false);
    try {
      const { data, error } = await client.storage.from(bucket).createSignedUrl(path, 3600);
      if (error || !data) throw error;
      U(data.signedUrl);
    } catch {
      E(true);
    }
  }
  return (
    <div className={s.voice}>
      {url ? (
        <audio
          controls
          autoPlay
          src={url}
          ref={el}
          onError={() => {
            U("");
            E(true);
          }}
          onEnded={() => {
            if (!heard)
              void hub(client, "listen", { chat, id })
                .then(() => H(true))
                .catch(() => {});
          }}
        />
      ) : (
        <button type="button" onClick={play}>
          ▶ {error ? "Повторить загрузку" : "Голосовое сообщение"} {!heard && "●"}
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          const v = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
          R(v);
          if (el.current) el.current.playbackRate = v;
        }}
        disabled={!url}
      >
        {rate}×
      </button>
      <button type="button" aria-label="Скачать запись" onClick={download}>
        ↓
      </button>
    </div>
  );
}
