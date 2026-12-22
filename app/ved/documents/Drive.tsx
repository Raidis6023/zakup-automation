"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import Button from "@/app/ui/Button";
import { useConfirmAction } from "@/app/ui/ConfirmAction";
import {
  accept,
  fileError,
  rows,
  sizeLabel,
  trail,
  validName,
  type Change,
  type Snapshot,
  type Item,
} from "@/lib/ved-documents/model";
import VedSectionIntro from "../VedSectionIntro";
import { Icon, PawIcon } from "./Icons";
import { change, loadDrive, upload, fileUrl } from "./client";
import s from "./drive.module.css";

const Viewer = dynamic(() => import("./Viewer"), {
  ssr: false,
  loading: () => <p role="status">Открываем документ…</p>,
});
const date = new Intl.DateTimeFormat("ru-RU");
type Scope = "folder" | "stars" | "trash";
type DialogState = { kind: "folder" } | { kind: "rename" | "move" | "options"; item: Item };
const message = (e: unknown) => (e instanceof Error ? e.message : "Не удалось выполнить действие.");
const labels = { name: "Название", updated: "Изменено", size: "Размер" };
const empty: Item[] = [];
const fullName = (index: Map<string, Item>, id: string | null) =>
  ["Заказы", ...trail(index, id).map((x) => x.name)].join(" / ");

export default function Drive() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [scope, setScope] = useState<Scope>("folder");
  const folder = useSearchParams().get("folder");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<keyof typeof labels>("name");
  const [direction, setDirection] = useState(1);
  const [grid, setGrid] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<DialogState>();
  const [current, setCurrent] = useState<Item>();
  const [undo, setUndo] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const confirm = useConfirmAction();
  const items = snapshot?.items ?? empty;
  const edit = snapshot?.canEdit;
  const index = useMemo(() => new Map(items.map((x) => [x.id, x])), [items]);
  const selected = folder ? index.get(folder) : undefined;
  const parent = selected && !selected.trashed && selected.size === null ? selected.id : null;
  const path = trail(index, parent);
  const shown = useMemo(
    () => rows(items, parent, scope, query, sort, direction),
    [items, parent, scope, query, sort, direction],
  );
  const wide = scope !== "folder" || !!query.trim();
  const deleted = undo ? index.get(undo) : null;
  const refresh = useCallback(async () => {
    request.current?.abort();
    const ctl = new AbortController();
    request.current = ctl;
    try {
      const data = await loadDrive(ctl.signal);
      if (!ctl.signal.aborted) {
        setSnapshot(data);
      }
    } catch (e) {
      if (!ctl.signal.aborted) {
        setError(message(e));
        setSnapshot(undefined);
        setCurrent(undefined);
        setDialog(undefined);
      }
    }
  }, []);
  useEffect(() => {
    // Next links, browser history and in-drive navigation share the same URL.
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted) return;
      setScope("folder");
      setQuery("");
      setCurrent(undefined);
      setDialog(undefined);
      setNotice("");
      void refresh();
    });
    return () => {
      mounted = false;
      request.current?.abort();
    };
  }, [folder, refresh]);
  function go(id: string | null) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("folder", id);
    else url.searchParams.delete("folder");
    if (window.location.href !== url.href) window.history.pushState(null, "", url);
    setScope("folder");
    setQuery("");
    setNotice("");
    setCurrent(undefined);
    setDialog(undefined);
  }
  function open(t: Item) {
    if (t.size === null) go(t.id);
    else {
      setDialog(undefined);
      setCurrent(t);
    }
  }
  async function mutate(c: Change) {
    if (busy) return;
    setBusy("Сохранение…");
    setError("");
    setNotice("");
    try {
      await change(c);
      setDialog(undefined);
      if (c.op === "trash") {
        setUndo(c.id);
        setNotice("Перемещено в корзину.");
      }
      if (c.op === "restore") {
        setUndo(undefined);
        setNotice("Восстановлено в исходной папке.");
      }
      if (c.op === "purge") {
        setUndo(undefined);
        setNotice("Файл удалён навсегда.");
      }
      if (c.op === "folder") {
        setScope("folder");
        setQuery("");
      }
      await refresh();
    } catch (e) {
      setError(message(e));
      if (c.op === "purge") await refresh();
    } finally {
      setBusy("");
    }
  }
  async function purge(t: Item) {
    if (!edit || !t.trashed || t.size === null || busy) return;
    if (
      await confirm(
        "Удалить навсегда",
        "Файл «" +
          t.name +
          "» будет удалён для всех сотрудников. Восстановить его из корзины будет невозможно.",
      )
    ) {
      await mutate({ op: "purge", id: t.id, version: t.updated });
    }
  }
  async function remove(t: Item) {
    setDialog(undefined);
    if (
      await confirm(
        "Переместить в корзину",
        "«" +
          t.name +
          "»" +
          (t.size === null ? " вместе со всем содержимым" : "") +
          " можно будет восстановить.",
      )
    ) {
      await mutate({ op: "trash", id: t.id, version: t.updated });
    }
  }
  async function receive(batch: File[]) {
    if (!batch.length || busy || !edit) return;
    const problems: string[] = [];
    let success = 0;
    setNotice("");
    setError("");
    for (const [i, file] of batch.entries()) {
      setBusy("Загрузка " + (i + 1) + " из " + batch.length + " · " + file.name);
      try {
        const err = fileError(file.name.trim(), file.size);
        if (err) throw Error(err);
        await upload(file, parent);
        success++;
      } catch (e) {
        problems.push(file.name + " — " + message(e));
      }
    }
    if (success) {
      setScope("folder");
      setQuery("");
      setNotice("Загружено файлов — " + success);
      await refresh();
    }
    if (problems.length) setError(problems.join(" · "));
    setBusy("");
  }
  function toggle(next: Scope) {
    setScope(scope === next ? "folder" : next);
    setQuery("");
    setNotice("");
  }
  function order(k: keyof typeof labels) {
    setDirection(sort === k ? -direction : k === "name" ? 1 : -1);
    setSort(k);
  }
  const pathButton = (id: string | null, name: string) => (
    <button type="button" onClick={() => go(id)}>
      {name}
    </button>
  );
  return (
    <VedSectionIntro
      className={s.drive}
      title="Документы"
      description=""
      actions={
        edit && !wide ? (
          <div className={s.actions}>
            <Button
              disabled={!!busy}
              variant="secondary"
              onClick={() => {
                setError("");
                setDialog({ kind: "folder" });
              }}
            >
              <Icon kind="folder" />
              Новая папка
            </Button>
            <Button title="До 10 МБ на файл" disabled={!!busy} onClick={() => picker.current?.click()}>
              <Icon kind="upload" />
              Загрузить
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className={s.body} data-file-drop-zone="Документы ВЭД">
        {edit && !wide && (
          <input
            type="file"
            hidden
            ref={picker}
            multiple
            accept={accept}
            disabled={!!busy}
            aria-label="Загрузить документы"
            onChange={(e) => {
              const batch = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              void receive(batch);
            }}
          />
        )}
        <nav className={s.trail} aria-label="Путь к папке">
          {(parent || wide) && (
            <button
              type="button"
              aria-label={wide ? "Вернуться в папку" : "На уровень выше"}
              onClick={() => go(wide ? parent : (path.at(-1)?.parent ?? null))}
            >
              <Icon kind="back" />
            </button>
          )}
          {wide ? (
            <>
              {pathButton(parent, "Заказы" + (parent ? " · " + (path.at(-1)?.name ?? "") : ""))}
              <Icon kind="next" />
              <strong>
                {scope === "trash" ? "Корзина" : scope === "stars" ? "Избранное" : "Результаты поиска"}
              </strong>
            </>
          ) : (
            <>
              {parent ? pathButton(null, "Заказы") : <strong>Заказы</strong>}
              {path.map((t) => (
                <Fragment key={t.id}>
                  <Icon kind="next" />
                  {t.id === parent ? <strong>{t.name}</strong> : pathButton(t.id, t.name)}
                </Fragment>
              ))}
            </>
          )}
        </nav>
        <div className={s.tools}>
          <label className={s.search}>
            <Icon kind="search" />
            <input
              type="search"
              aria-label="Поиск по документам"
              placeholder={scope === "folder" ? "Поиск по всем документам" : "Поиск по названию"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button
            title="Избранное"
            aria-label="Избранное"
            aria-pressed={scope === "stars"}
            onClick={() => toggle("stars")}
          >
            <Icon kind="star" filled={scope === "stars"} />
            <span>Избранное</span>
          </button>
          {edit && (
            <button
              title="Корзина"
              aria-label="Корзина"
              aria-pressed={scope === "trash"}
              onClick={() => toggle("trash")}
            >
              <Icon kind="trash" />
            </button>
          )}
          <div className={s.group}>
            {(["list", "grid"] as const).map((k, i) => (
              <button
                key={k}
                title={i ? "Плитка" : "Список"}
                aria-label={i ? "Плитка" : "Список"}
                aria-pressed={grid === !!i}
                onClick={() => setGrid(!!i)}
              >
                <Icon kind={k} />
              </button>
            ))}
          </div>
          <button
            disabled={!!busy}
            title="Обновить"
            aria-label="Обновить"
            onClick={() => {
              setError("");
              void refresh();
            }}
          >
            <Icon kind="restore" />
          </button>
        </div>
        {error && !dialog && (
          <p role="alert" className={s.error}>
            {error}
          </p>
        )}
        <div role="status" className={s.status}>
          {busy || notice || (!snapshot && !error ? "Загрузка документов…" : "")}
          {!busy && deleted?.trashed && !deleted.purging && (
            <button onClick={() => mutate({ op: "restore", id: deleted.id, version: deleted.updated })}>
              Вернуть «{deleted.name}»
            </button>
          )}
        </div>
        {snapshot &&
          (shown.length ? (
            <div className={grid ? s.grid : s.list}>
              {!grid && (
                <div className={s.header}>
                  {(Object.keys(labels) as Array<keyof typeof labels>).map((k) => (
                    <button key={k} onClick={() => order(k)}>
                      {k === "updated" && scope === "trash" ? "Удалено" : labels[k]}
                      {sort === k && (
                        <span style={{ transform: direction < 0 ? "rotate(180deg)" : undefined }}>
                          <Icon kind="up" />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {shown.map((t) => (
                <div key={t.id} className={s.row}>
                  <button className={s.open} disabled={t.trashed} onClick={() => open(t)}>
                    <PawIcon item={t} size={grid ? 50 : 32} />
                    <span>
                      {t.name}
                      {wide && (
                        <small>
                          {t.purging
                            ? "Удаление не завершено. Повторите удаление."
                            : fullName(index, t.parent)}
                        </small>
                      )}
                    </span>
                  </button>
                  <span className={s.date}>{date.format(new Date(t.updated))}</span>
                  <span className={s.size}>{sizeLabel(t.size)}</span>
                  {t.trashed ? (
                    <>
                      <button
                        className={s.restore}
                        disabled={!!busy || t.purging}
                        onClick={() => mutate({ op: "restore", id: t.id, version: t.updated })}
                        title="Восстановить"
                        aria-label={"Восстановить " + t.name}
                      >
                        <Icon kind="restore" />
                      </button>
                      {edit && t.size !== null && (
                        <button
                          className={s.purge}
                          disabled={!!busy}
                          onClick={() => purge(t)}
                          title="Удалить навсегда"
                          aria-label={"Удалить навсегда · " + t.name}
                        >
                          <Icon kind="trash" />
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        className={s.star}
                        aria-pressed={t.star}
                        disabled={!!busy}
                        title={t.star ? "Убрать из избранного" : "В избранное"}
                        aria-label={"Избранное · " + t.name}
                        onClick={() => mutate({ op: t.star ? "unstar" : "star", id: t.id })}
                      >
                        <Icon kind="star" filled={t.star} />
                      </button>
                      <button
                        className={s.more}
                        aria-label={"Действия · " + t.name}
                        title="Действия"
                        onClick={() => {
                          setError("");
                          setDialog({ kind: "options", item: t });
                        }}
                      >
                        <Icon kind="more" />
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className={s.blank}>
              <PawIcon open size={56} />
              <strong>
                {query
                  ? "Ничего не найдено"
                  : scope === "stars"
                    ? "В избранном пока пусто"
                    : scope === "trash"
                      ? "Корзина пуста"
                      : "Папка пуста"}
              </strong>
              {!wide && edit && (
                <span>
                  {parent
                    ? "Перетащите файлы сюда или нажмите «Загрузить»."
                    : "Создайте папку поставщика или загрузите документы."}
                </span>
              )}
            </div>
          ))}
        {shown.length > 0 && (
          <div className={s.count}>
            Папок — {shown.filter((t) => t.size === null).length} · Файлов —{" "}
            {shown.filter((t) => t.size !== null).length}
          </div>
        )}
        {dialog && (
          <DriveDialog
            key={dialog.kind}
            state={dialog}
            index={index}
            parent={parent}
            close={() => {
              setDialog(undefined);
              setError("");
            }}
            open={open}
            edit={!!edit}
            remove={remove}
            setDialog={setDialog}
            mutate={mutate}
            error={error}
            busy={!!busy}
          />
        )}
        {current && (
          <Viewer
            key={current.id}
            item={current}
            path={trail(index, current.parent)}
            files={items
              .filter((t) => t.parent === current.parent && t.size !== null && !t.trashed)
              .sort((a, b) => a.name.localeCompare(b.name, "ru", { numeric: true }))}
            open={setCurrent}
            go={go}
            close={() => setCurrent(undefined)}
          />
        )}
      </div>
    </VedSectionIntro>
  );
}

function DriveDialog({
  state,
  index,
  parent,
  close,
  open,
  edit,
  remove,
  setDialog,
  mutate,
  error,
  busy,
}: {
  state: DialogState;
  index: Map<string, Item>;
  parent: string | null;
  close: () => void;
  open: (t: Item) => void;
  edit: boolean;
  remove: (t: Item) => void;
  setDialog: (state: DialogState) => void;
  mutate: (c: Change) => void;
  error: string;
  busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const item = state.kind === "folder" ? null : state.item;
  const [name, setName] = useState(item?.name ?? "");
  const [dest, setDest] = useState("");
  const move = state.kind === "move";
  const valid = move ? !!dest : validName(name.trim());
  const folders =
    move && item
      ? [
          { id: "root", name: "Заказы" },
          ...Array.from(index.values())
            .filter((f) => !f.trashed && f.size === null && !trail(index, f.id).includes(item))
            .map((f) => ({ id: f.id, name: fullName(index, f.id) })),
        ]
          .filter((x) => x.id !== (item.parent ?? "root"))
          .sort((a, b) => a.name.localeCompare(b.name, "ru"))
      : [];
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector("input")?.select();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={s.dialog}
      ref={ref}
      aria-labelledby="ved-doc-title"
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2 id="ved-doc-title">
          {state.kind === "folder"
            ? "Новая папка"
            : move
              ? "Переместить"
              : state.kind === "rename"
                ? "Переименовать"
                : item?.name}
        </h2>
        <button type="button" aria-label="Закрыть" disabled={busy} onClick={close}>
          <Icon kind="x" />
        </button>
      </header>
      {state.kind === "options" && item ? (
        <div className={s.options}>
          <small>
            {fullName(index, item.parent)} · {item.size !== null ? sizeLabel(item.size) + " · " : ""}
            {date.format(new Date(item.updated))}
          </small>
          <button onClick={() => open(item)}>
            <Icon kind="next" />
            Открыть
          </button>
          {item.size !== null && (
            <a href={fileUrl(item.id)} download={item.name}>
              <Icon kind="download" />
              Скачать
            </a>
          )}
          {edit && (
            <>
              <button onClick={() => setDialog({ kind: "rename", item })}>
                <Icon kind="edit" />
                Переименовать
              </button>
              <button onClick={() => setDialog({ kind: "move", item })}>
                <Icon kind="move" />
                Переместить
              </button>
              <button className={s.error} onClick={() => remove(item)}>
                <Icon kind="trash" />В корзину
              </button>
            </>
          )}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid || busy) return;
            if (state.kind === "folder") mutate({ op: "folder", name: name.trim(), parent });
            else if (item)
              mutate({
                op: move ? "move" : "rename",
                id: item.id,
                version: item.updated,
                parent: dest === "root" ? null : dest || null,
                name: name.trim(),
              });
          }}
        >
          {move ? (
            <label>
              {item?.name}
              <select aria-label="Папка назначения" value={dest} onChange={(e) => setDest(e.target.value)}>
                <option value="">
                  {folders.length ? "Выберите папку назначения" : "Нет доступных папок"}
                </option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Название
              <input
                aria-label="Название"
                value={name}
                maxLength={220}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}
          {error && (
            <p role="alert" className={s.error}>
              {error}
            </p>
          )}
          <footer>
            <Button variant="secondary" disabled={busy} onClick={close}>
              Отмена
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              {move ? "Переместить" : item ? "Сохранить" : "Создать"}
            </Button>
          </footer>
        </form>
      )}
    </dialog>
  );
}
