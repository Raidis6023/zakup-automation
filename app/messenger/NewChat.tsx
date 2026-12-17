"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { createClient } from "@/lib/supabase/client";
import { groupPhotoBucket, prepareGroupPhoto } from "./groupPhoto";
import { ChatIcon } from "./ChatIcon";
import { Avatar } from "./appearance";
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;
type Person = { id: string; name: string };
type Step = "mode" | "direct" | "members" | "details";

type KnownChat = { peer?: string; avatar_path?: string | null; online?: boolean };

export default function NewChat({ client, userId, chats, onClose, onCreated }: {
  client: Client; userId: string; chats: KnownChat[]; onClose: () => void; onCreated: (id: string) => void;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [filter, setFilter] = useState("");
  const [step, setStep] = useState<Step>("mode");
  const [title, setTitle] = useState("");
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [preview, setPreview] = useState("");
  const [processing, setProcessing] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [directoryError, setDirectoryError] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ key: string; id: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const focus = useRef<HTMLInputElement>(null);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { focus.current?.focus(); }, [step]);
  useEffect(() => {
    const abort = new AbortController();
    void client.rpc("workspace_chat_directory").abortSignal(abort.signal).then(result => {
      if (abort.signal.aborted) return;
      if (result.error) setDirectoryError(true);
      else setPeople(result.data as Person[]);
    });
    return () => abort.abort();
  }, [client]);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  async function choosePhoto(file: File) {
    setError("");
    setProcessing(true);
    try {
      const image = await prepareGroupPhoto(file);
      setPreview(URL.createObjectURL(image));
      setPhoto(image);
      request.current = null;
    } catch {
      setError("Не удалось открыть фото. Выберите JPG, PNG или WebP до 10 МБ.");
    } finally {
      setProcessing(false);
    }
  }

  async function create(members: string[], name: string | null) {
    if (pending) return;
    setPending(true);
    setError("");
    const key = JSON.stringify([members, name, Boolean(name && photo)]);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    const id = request.current.id;
    const path = name && photo ? "groups/" + userId + "/" + id + ".jpg" : null;
    try {
      if (path && photo) {
        const { error } = await client.storage.from(groupPhotoBucket).upload(path, photo, { upsert: false });
        // Retrying the same request after a dropped response can hit the original object.
        if (error && !("statusCode" in error && String(error.statusCode) === "409")) {
          setError("Фото не загрузилось. Проверьте подключение и повторите попытку.");
          return;
        }
      }
      const result = await client.rpc("workspace_chat_create_everyday", {
        p_members: members, p_title: name, p_request: id, p_avatar: path,
      });
      if (result.error || !result.data) {
        // Only discard an unbound upload on a definitive rejection.
        if (path && result.status >= 400 && result.status < 500) {
          await client.storage.from(groupPhotoBucket).remove([path]);
        }
        throw new Error();
      }
      onCreated(result.data as string);
    } catch {
      setError("Не удалось открыть чат. Попробуйте ещё раз.");
    } finally {
      setPending(false);
    }
  }

  function go(next: Step) {
    setStep(next);
    setFilter("");
    setError("");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || processing) return;
    if (step === "members" && selected.length) go("details");
    if (step === "details" && title.trim()) void create(selected, title.trim());
  }

  const known = new Map(chats.filter(chat => chat.peer).map(chat => [chat.peer, chat]));
  const chosen = people?.filter(person => selected.includes(person.id)) ?? [];
  function personAvatar(person: Person) {
    return <Avatar name={person.name} path={known.get(person.id)?.avatar_path} client={client} />;
  }
  function toggle(id: string) {
    setSelected(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]);
  }
  const visible = people?.filter(person => person.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const heading = step === "mode" ? "Новый чат" : step === "direct" ? "Написать сотруднику" : step === "members" ? "Добавить участников" : "Новая группа";

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="messenger-new-chat-title" onCancel={event => {
    event.preventDefault();
    if (!pending) onClose();
  }}>
    <form onSubmit={submit}>
      <div className={styles.createHeading}>
        {step !== "mode" && <button className={styles.createBack} type="button" aria-label="Назад" disabled={pending || processing}
          onClick={() => go(step === "details" ? "members" : "mode")}>←</button>}
        <h2 id="messenger-new-chat-title">{heading}</h2>
      </div>
      {step === "mode" && <div className={styles.createChoices}>
        <button type="button" onClick={() => go("direct")}>Написать сотруднику <span aria-hidden="true">→</span></button>
        <button type="button" onClick={() => go("members")}>Создать группу <span aria-hidden="true">→</span></button>
      </div>}
      {(step === "direct" || step === "members") && <fieldset disabled={pending}>
        {step === "members" && chosen.length > 0 && <div className={styles.selectedPeople} aria-label="Выбранные участники">
          {chosen.map(person => <button type="button" key={person.id} aria-label={"Исключить " + person.name}
            onClick={() => toggle(person.id)}>{personAvatar(person)}<span>{person.name}</span>×</button>)}
        </div>}
        <input ref={focus} aria-label="Поиск сотрудников" placeholder="Найти сотрудника" value={filter} onChange={event => setFilter(event.target.value)} />
        <div className={styles.createDirectory}>
          {visible?.map(person => {
            const checked = selected.includes(person.id);
            const contact = known.get(person.id);
            return <button type="button" key={person.id} aria-label={person.name}
              aria-pressed={step === "members" ? checked : undefined}
              disabled={step === "members" && selected.length >= 49 && !checked}
              onClick={() => step === "direct" ? void create([person.id], null) : toggle(person.id)}>
              {personAvatar(person)}
              <span className={styles.personName}>{person.name}
                {contact && <small>{contact.online ? "В сети" : "Не в сети"}</small>}
              </span>
              {step === "members" && <span className={styles.personCheck} aria-hidden="true" />}
            </button>;
          })}
          {!people && !directoryError && <p role="status">Загружаем сотрудников…</p>}
          {directoryError && <p role="alert">Не удалось загрузить список сотрудников.</p>}
          {visible?.length === 0 && <p>Сотрудники не найдены.</p>}
        </div>
      </fieldset>}
      {step === "details" && <fieldset disabled={pending || processing} className={styles.groupCreateFields}>
        <input type="file" hidden ref={picker} accept="image/jpeg,image/png,image/webp" aria-label="Файл фотографии группы"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void choosePhoto(file);
          }} />
        <button type="button" className={styles.groupPhoto} aria-label={photo ? "Заменить фото" : "Загрузить фото"}
          title={photo ? "Заменить фото" : "Загрузить фото"} onClick={() => picker.current?.click()}>
          {photo && preview ?
            /* eslint-disable-next-line @next/next/no-img-element */
            <img alt="Предпросмотр фото группы" src={preview} /> : <ChatIcon name="camera" />}
          <span aria-hidden="true">+</span>
        </button>
        {photo && <button className={styles.clearPhoto} type="button" onClick={() => {
          setPhoto(null); setPreview(""); request.current = null; setError("");
        }}>Убрать фото</button>}
        <label>Название группы<input ref={focus} value={title} onChange={event => setTitle(event.target.value)} maxLength={100} /></label>
        <strong>Участники · {chosen.length + 1} с вами</strong>
        <div className={styles.groupRoster}>
          {chosen.map(person => <div key={person.id}>{personAvatar(person)}<span>{person.name}</span></div>)}
        </div>
      </fieldset>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        {step === "members" && <small aria-live="polite">Выбрано {selected.length} из 49</small>}
        <button type="button" onClick={onClose} disabled={pending}>Отмена</button>
        {step === "members" && <button className={styles.primary} disabled={!selected.length}>Далее <span aria-hidden="true">→</span></button>}
        {step === "details" && <button className={styles.primary} disabled={pending || processing || !title.trim()}>{pending ? "Создаём…" : "Создать группу"}</button>}
      </div>
    </form>
  </dialog>;
}
