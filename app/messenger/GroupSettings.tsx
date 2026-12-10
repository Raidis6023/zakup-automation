"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { createClient } from "@/lib/supabase/client";
import { Avatar } from "./appearance";
import styles from "./messenger.module.css";

type Client = ReturnType<typeof createClient>;
type Person = { id: string; name: string; avatar_path?: string | null };
type Group = { description: string; owner_id: string | null; can_edit: boolean; can_manage_members: boolean; people: Person[] };

export default function GroupSettings({ client, chatId, initialTitle, onClose, onSaved }: {
  client: Client; chatId: string; initialTitle: string; onClose: () => void; onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [directory, setDirectory] = useState<Person[]>([]);
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [directoryError, setDirectoryError] = useState(false);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    async function load() {
      const result = await client.rpc("workspace_chat_group", { p_chat: chatId }).abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      if (result.error || !result.data) { setError("Не удалось загрузить настройки группы."); return; }
      const details = result.data as Group;
      setGroup(details);
      setDescription(details.description);
      setSelected(details.people.map(person => person.id));
      if (!details.can_manage_members) return;
      const people = await client.rpc("workspace_chat_directory").abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      if (people.error) setDirectoryError(true);
      else setDirectory(people.data as Person[]);
    }
    void load();
    return () => controller.abort();
  }, [client, chatId]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!group?.can_edit || !title.trim() || saving || selected.length > 50) return;
    setSaving(true);
    setError("");
    const membershipChanged = selected.length !== group.people.length || group.people.some(person => !selected.includes(person.id));
    const { error } = await client.rpc("workspace_chat_group_save", {
      p_chat: chatId, p_title: title.trim(), p_description: description.trim(),
      p_members: group.can_manage_members && membershipChanged ? selected : null,
    });
    if (error) {
      setError("Не удалось сохранить настройки группы.");
      setSaving(false);
      return;
    }
    onSaved();
    onClose();
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="messenger-group-title" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }}>
    <form onSubmit={save}>
      <h2 id="messenger-group-title">Настройки группы</h2>
      {!group && !error && <p role="status">Загружаем настройки…</p>}
      {group && <fieldset className={styles.settingsFields} disabled={saving}>
        <label>Название<input value={title} onChange={event => setTitle(event.target.value)} maxLength={100} readOnly={!group.can_edit} /></label>
        <label>Описание<textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={400} rows={3} readOnly={!group.can_edit} /></label>
        <h3>Участники · {selected.length}</h3>
        <div className={styles.people}>{group.people.map(person => (
          <div className={styles.groupPerson} key={person.id}>
            <Avatar client={client} name={person.name} path={person.avatar_path} />
            <span>{person.name}{person.id === group.owner_id && <small>Владелец</small>}</span>
            {group.can_manage_members && person.id !== group.owner_id && <button type="button" onClick={() => setSelected(current => current.includes(person.id) ? current.filter(id => id !== person.id) : [...current, person.id])}>
              {selected.includes(person.id) ? "Убрать" : "Вернуть"}
            </button>}
          </div>
        ))}</div>
        {group.can_manage_members && <>
          <label>Добавить сотрудника<input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Имя сотрудника" /></label>
          {directoryError && <p role="status">Список сотрудников недоступен.</p>}
          <div className={styles.people}>{directory.filter(person => !group.people.some(member => member.id === person.id)
            && person.name.toLowerCase().includes(filter.trim().toLowerCase())).map(person => (
            <label key={person.id}><input type="checkbox" checked={selected.includes(person.id)}
              onChange={() => setSelected(current => current.includes(person.id) ? current.filter(id => id !== person.id) : [...current, person.id])} />{person.name}</label>
          ))}</div>
          {selected.length > 50 && <p role="status">В группе может быть до 50 участников.</p>}
        </>}
        {!group.owner_id && <p>У этой группы нет назначенного владельца. Участники могут менять название и описание.</p>}
      </fieldset>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        <button type="button" onClick={onClose} disabled={saving}>Закрыть</button>
        {group?.can_edit && <button className={styles.primary} disabled={saving || !title.trim() || selected.length > 50}>Сохранить</button>}
      </div>
    </form>
  </dialog>;
}
