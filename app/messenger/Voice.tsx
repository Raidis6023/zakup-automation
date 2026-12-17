"use client";
import { useEffect, useRef, useState } from "react";
import { bucket } from "./attachment";
import { hub, Modal, type Client } from "./Hub";
import s from "./messenger.module.css";

export function Recorder({
  close,
  attach,
  pulse,
}: {
  close: () => void;
  attach: (file: File) => void;
  pulse: () => void;
}) {
  const rec = useRef<MediaRecorder | null>(null),
    stream = useRef<MediaStream | null>(null);
  const [state, set] = useState("loading"),
    [seconds, S] = useState(0),
    [record, R] = useState<{ file: File; url: string }>();
  useEffect(() => {
    let active = true;
    let url = "";
    async function start() {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.current = mic;
        if (!active) {
          mic.getTracks().forEach((t) => t.stop());
          return;
        }
        const r = new MediaRecorder(mic);
        rec.current = r;
        const parts: Blob[] = [];
        r.ondataavailable = (e) => {
          if (e.data.size) parts.push(e.data);
        };
        r.onstop = () => {
          mic.getTracks().forEach((t) => t.stop());
          if (!active) return;
          const ext = r.mimeType.includes("mp4") ? "m4a" : r.mimeType.includes("ogg") ? "ogg" : "webm";
          const file = new File(parts, ["voice", Date.now()].join("-") + "." + ext, { type: r.mimeType });
          url = URL.createObjectURL(file);
          R({ file, url });
          set("done");
        };
        r.start(500);
        set("recording");
      } catch {
        stream.current?.getTracks().forEach((t) => t.stop());
        if (active) set("error");
      }
    }
    void start();
    return () => {
      active = false;
      const r = rec.current;
      if (r && r.state !== "inactive") r.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => S((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [state]);
  useEffect(() => {
    if (state === "recording") {
      if (seconds >= 900) rec.current?.stop();
      else if (seconds % 3 === 0) pulse();
    }
  }, [state, seconds, pulse]);
  return (
    <Modal title="Голосовое сообщение" close={close}>
      {state === "error" ? (
        <p role="alert">Микрофон недоступен. Проверьте разрешение в браузере.</p>
      ) : state === "loading" ? (
        <small>Подключаем микрофон…</small>
      ) : (
        <strong>
          {state === "recording" ? "● Запись" : state === "paused" ? "Пауза" : "Записано"} ·{" "}
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </strong>
      )}
      {record ? (
        <>
          <audio controls src={record.url} />
          <button
            type="button"
            onClick={() => {
              attach(record.file);
              close();
            }}
          >
            Прикрепить запись
          </button>
        </>
      ) : (
        ["recording", "paused"].includes(state) && (
          <div className={s.tools}>
            <button
              type="button"
              onClick={() => {
                if (state === "recording") {
                  rec.current?.pause();
                  set("paused");
                } else {
                  rec.current?.resume();
                  set("recording");
                }
              }}
            >
              {state === "recording" ? "Пауза" : "Продолжить"}
            </button>
            <button type="button" onClick={() => rec.current?.stop()}>
              Остановить и прослушать
            </button>
          </div>
        )
      )}
      <button type="button" onClick={close}>
        Отмена
      </button>
    </Modal>
  );
}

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
