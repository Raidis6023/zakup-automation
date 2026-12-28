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
import { DriveMenu, SortOptions, sortLabels, type MenuTarget, type SortKey } from "./DriveMenu";
import { Icon, PawIcon } from "./Icons";
import * as workingDrive from "./client";
import s from "./drive.module.css";

const Viewer = dynamic(() => import("./Viewer"), {
  ssr: false,
  loading: () => <p role="status">Открываем документ…</p>,
});
const date = new Intl.DateTimeFormat("ru-RU");
type Scope = "folder" | "stars" | "trash";
type DialogState = { kind: "folder" } | { kind: "rename" | "move"; item: Item };
const message = (e: unknown) => (e instanceof Error ? e.message : "Не удалось выполнить действие.");
const empty: Item[] = [];
const fullName = (index: Map<string, Item>, id: string | null) =>
  ["Заказы", ...trail(index, id).map((x) => x.name)].join(" / ");

type DriveClient = Pick<typeof workingDrive, "change" | "loadDrive" | "upload" | "fileUrl">;
export default function Drive({ client = workingDrive, favoriteMenu = false }: {
  client?: DriveClient;
  favoriteMenu?: boolean;
}) {
  const { change, loadDrive, upload, fileUrl } = client;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [scope, setScope] = useState<Scope>("folder");
  const folder = useSearchParams().get("folder");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [direction, setDirection] = useState(1);
  const [grid, setGrid] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<DialogState>();
  const [menu, setMenu] = useState<MenuTarget>();
  const dismiss = useCallback(() => setMenu(undefined), []);
  const [current, setCurrent] = useState<Item>();
  const [undo, setUndo] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const hold = useRef<number | undefined>(undefined);
  const cancelHold = useCallback(() => window.clearTimeout(hold.current), []);
  useEffect(() => cancelHold, [cancelHold, folder]);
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
  }, [loadDrive]);
  useEffect(() => {
    // Next links, browser history and in-drive navigation share the same URL.
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted) return;
      setScope("folder");
      setMenu(undefined);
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
        client !== workingDrive ? "Файл будет удалён только из песочницы." : "Файл «" +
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
        await upload(file, parent, percent=>setBusy("Загрузка "+(i+1)+" из "+batch.length+" · "+percent+"% · "+file.name));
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
  function showActions(item: Item, target: HTMLElement, point?: { clientX: number; clientY: number }) {
    if (busy || (item.trashed && !edit)) return;
    const anchor = target instanceof HTMLButtonElement ? target : target.querySelector("button");
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const x = point?.clientX ?? rect.left + 45;
    const y = point?.clientY ?? rect.top + rect.height / 2;
    setError("");
    setMenu({ kind: "item", item, anchor, x, y });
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
            <Button title="До 100 МБ на файл" disabled={!!busy} onClick={() => picker.current?.click()}>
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
            className={s.sorter}
            aria-label={"Сортировка · " + sortLabels[sort] + (direction === 1 ? " · по возрастанию" : " · по убыванию")}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "sort"}
            onClick={(e) => setMenu(menu?.kind === "sort" ? undefined : { kind: "sort", anchor: e.currentTarget })}
          >
            <Icon kind={direction === 1 ? "asc" : "desc"} />
            <span>{sort === "added" ? "По дате" : sortLabels[sort]}</span>
            <Icon kind="down" />
          </button>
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
          {scope !== "trash" && !busy && deleted?.trashed && !deleted.purging && (
            <button onClick={() => mutate({ op: "restore", id: deleted.id, version: deleted.updated })}>
              Вернуть «{deleted.name}»
            </button>
          )}
        </div>
        {snapshot &&
          (shown.length ? (
            <div className={grid ? s.grid : s.list}>
              {shown.map((t) => (
                <div
                  key={t.id}
                  className={s.row}
                  data-trash={t.trashed || undefined}
                  data-selected={(menu?.kind === "item" && menu.item.id === t.id) || undefined}
                  onTouchStart={(e) => {
                    cancelHold();
                    if (busy || e.touches.length !== 1) return;
                    const row = e.currentTarget;
                    const { clientX, clientY } = e.touches[0];
                    hold.current = window.setTimeout(() => {
                      if (!row.isConnected) return;
                      showActions(t, row, { clientX, clientY });
                    }, 500);
                  }}
                  onTouchMove={cancelHold}
                  onTouchCancel={cancelHold}
                  onTouchEnd={cancelHold}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    cancelHold();
                    showActions(t, e.currentTarget, e);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
                    e.preventDefault();
                    showActions(t, e.currentTarget);
                  }}
                >
                  <button
                    className={s.open}
                    aria-haspopup={t.trashed ? "menu" : undefined}
                    aria-expanded={t.trashed ? menu?.kind === "item" && menu.item.id === t.id : undefined}
                    onClick={(e) => {
                      if (!t.trashed) return open(t);
                      showActions(t, e.currentTarget, e.detail ? e : undefined);
                    }}
                  >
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
                  <span className={s.date} title={t.added ? "Дата добавления" : "Дата добавления неизвестна"}>
                    {t.added ? date.format(new Date(t.added)) : "—"}
                  </span>
                  <span className={s.size}>{sizeLabel(t.size)}</span>
                  {!t.trashed && (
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
        {menu && (
          <DriveMenu target={menu} dismiss={dismiss}>
            {menu.kind === "sort" ? (
              <SortOptions sort={sort} direction={direction} onSort={setSort} onDirection={setDirection} />
            ) : menu.item.trashed ? (
              <>
                <button
                  role="menuitem"
                  disabled={!edit || !!busy || menu.item.purging}
                  onClick={() => mutate({ op: "restore", id: menu.item.id, version: menu.item.updated })}
                >
                  <Icon kind="restore" />Восстановить
                </button>
                {edit && menu.item.size !== null && (
                  <button role="menuitem" className={s.error} disabled={!!busy} onClick={() => purge(menu.item)}>
                    <Icon kind="trash" />Удалить навсегда
                  </button>
                )}
              </>
            ) : (
              <>
                <button role="menuitem" onClick={() => open(menu.item)}>
                  <Icon kind="open" />
                  Открыть
                </button>
                {menu.item.size !== null && (
                  <a role="menuitem" href={fileUrl(menu.item.id)} download={menu.item.name}>
                    <Icon kind="download" />
                    Скачать
                  </a>
                )}
                {favoriteMenu && (
                  <button role="menuitem" disabled={!!busy}
                    onClick={() => mutate({ op: menu.item.star ? "unstar" : "star", id: menu.item.id })}>
                    <Icon kind="star" filled={menu.item.star} />
                    {menu.item.star ? "Убрать из избранного" : "В избранное"}
                  </button>
                )}
                {edit && (
                  <>
                    <button role="menuitem" onClick={() => setDialog({ kind: "rename", item: menu.item })}>
                      <Icon kind="edit" />
                      Переименовать
                    </button>
                    <button role="menuitem" onClick={() => setDialog({ kind: "move", item: menu.item })}>
                      <Icon kind="move" />
                      Переместить
                    </button>
                    <hr />
                    <button role="menuitem" className={s.error} onClick={() => remove(menu.item)}>
                      <Icon kind="trash" />В корзину
                    </button>
                  </>
                )}

              </>
            )}
          </DriveMenu>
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
            mutate={mutate}
            error={error}
            busy={!!busy}
          />
        )}
        {current && (
          <Viewer
            key={current.id}
            fileUrl={fileUrl}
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
  mutate,
  error,
  busy,
}: {
  state: DialogState;
  index: Map<string, Item>;
  parent: string | null;
  close: () => void;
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
              : "Переименовать"}
        </h2>
        <button type="button" aria-label="Закрыть" disabled={busy} onClick={close}>
          <Icon kind="x" />
        </button>
      </header>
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
    </dialog>
  );
}
