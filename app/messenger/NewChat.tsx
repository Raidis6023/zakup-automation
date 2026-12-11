"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { createClient } from "@/lib/supabase/client";
import { Avatar } from "./appearance";
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;
type Person = { id: string; name: string };
type Step = "mode" | "direct" | "members" | "details";

const avatars = [
  ["📦", "Товары"], ["🚚", "Доставка"], ["🛒", "Закуп"], ["📊", "Аналитика"], ["🧾", "Документы"], ["👥", "Команда"],
] as const;

export default function NewChat({ client, onClose, onCreated }: {
  client: Client; onClose: () => void; onCreated: (id: string) => void;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [filter, setFilter] = useState("");
  const [step, setStep] = useState<Step>("mode");
  const [title, setTitle] = useState("");
  const [avatar, setAvatar] = useState<string | null>(null);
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

  async function create(members: string[], name: string | null) {
    if (pending) return;
    setPending(true);
    setError("");
    const key = JSON.stringify([members, name, name ? avatar : null]);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    const result = await client.rpc("workspace_chat_create_everyday", {
      p_members: members, p_title: name, p_request: request.current.id, p_avatar: name ? avatar : null,
    });
    if (result.error || !result.data) {
      setError("Не удалось открыть чат. Попробуйте ещё раз.");
      setPending(false);
    } else onCreated(result.data as string);
  }

  function go(next: Step) {
    setStep(next);
    setFilter("");
    setError("");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (step === "members" && selected.length) go("details");
    if (step === "details" && title.trim()) void create(selected, title.trim());
  }

  const visible = people?.filter(person => person.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const heading = step === "mode" ? "Новый чат" : step === "direct" ? "Написать сотруднику" : step === "members" ? "Выбрать участников" : "Настроить группу";

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="messenger-new-chat-title" onCancel={event => {
    event.preventDefault();
    if (!pending) onClose();
  }}>
    <form onSubmit={submit}>
      <div className={styles.createHeading}>
        {step !== "mode" && <button className={styles.createBack} type="button" aria-label="Назад" disabled={pending}
          onClick={() => go(step === "details" ? "members" : "mode")}>←</button>}
        <h2 id="messenger-new-chat-title">{heading}</h2>
      </div>
      {step === "mode" && <div className={styles.createChoices}>
        <button type="button" onClick={() => go("direct")}>Написать сотруднику <span aria-hidden="true">→</span></button>
        <button type="button" onClick={() => go("members")}>Создать группу <span aria-hidden="true">→</span></button>
      </div>}
      {(step === "direct" || step === "members") && <fieldset disabled={pending}>
        <input ref={focus} aria-label="Поиск сотрудников" placeholder="Найти сотрудника" value={filter} onChange={event => setFilter(event.target.value)} />
        {step === "members" && selected.length > 0 && <div className={styles.selectedPeople} aria-label="Выбранные участники">
          {people?.filter(person => selected.includes(person.id)).map(person => (
            <button type="button" key={person.id} aria-label={"Исключить " + person.name}
              onClick={() => setSelected(selected.filter(id => id !== person.id))}>{person.name} <span aria-hidden="true">×</span></button>
          ))}
        </div>}
        <div className={styles.createDirectory}>
          {visible?.map(person => step === "direct"
            ? <button type="button" key={person.id} onClick={() => void create([person.id], null)}><Avatar name={person.name} />{person.name}</button>
            : <button type="button" key={person.id} aria-pressed={selected.includes(person.id)}
                disabled={selected.length === 49 && !selected.includes(person.id)}
                onClick={() => setSelected(selected.includes(person.id) ? selected.filter(id => id !== person.id) : [...selected, person.id])}>
                <Avatar name={person.name} />{person.name}<span className={styles.personCheck} aria-hidden="true">{selected.includes(person.id) ? "✓" : "+"}</span>
              </button>)}
          {!people && !directoryError && <p role="status">Загружаем сотрудников…</p>}
          {directoryError && <p role="alert">Не удалось загрузить список сотрудников.</p>}
          {visible?.length === 0 && <p>Сотрудники не найдены.</p>}
        </div>
      </fieldset>}
      {step === "details" && <fieldset disabled={pending} className={styles.groupCreateFields}>
        <label>Название группы<input ref={focus} value={title} onChange={event => setTitle(event.target.value)} maxLength={100} /></label>
        <div className={styles.groupAvatarPicker} role="group" aria-label="Аватар группы">
          {avatars.map(([icon, label]) => <button key={icon} type="button" title={label} aria-label={label}
            aria-pressed={avatar === icon} onClick={() => setAvatar(avatar === icon ? null : icon)}>{icon}</button>)}
        </div>
        <p>Участников вместе с вами: {selected.length + 1}</p>
      </fieldset>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        <button type="button" onClick={onClose} disabled={pending}>Отмена</button>
        {step === "members" && <button className={styles.primary} disabled={!selected.length}>Далее</button>}
        {step === "details" && <button className={styles.primary} disabled={pending || !title.trim()}>{pending ? "Создаём…" : "Создать группу"}</button>}
      </div>
    </form>
  </dialog>;
}
