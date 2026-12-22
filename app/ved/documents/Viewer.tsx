"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import ButtonLink from "@/app/ui/ButtonLink";
import { extension, sizeLabel, type Item } from "@/lib/ved-documents/model";
import type { Parsed, Sheet } from "./office.worker";
import { PawIcon, Icon, type Glyph } from "./Icons";
import SheetPage from "./SheetPage";
import s from "./drive.module.css";

function Tool({
  icon,
  label,
  onClick,
  active,
  disabled,
}: {
  icon: Glyph;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
    >
      <Icon kind={icon} />
    </button>
  );
}
function PdfPage({
  pdf,
  num,
  width,
  mini = false,
}: {
  pdf: PDFDocumentProxy;
  num: number;
  width: number;
  mini?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(!mini);
  useEffect(() => {
    if (!mini || !canvas.current) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setReady(true);
        obs.disconnect();
      }
    });
    obs.observe(canvas.current);
    return () => obs.disconnect();
  }, [mini]);
  useEffect(() => {
    const node = canvas.current;
    if (!node || !width || !ready) return;
    let live = true;
    let task: RenderTask | undefined;
    pdf
      .getPage(num)
      .then(async (page) => {
        if (!live) return;
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(
          (width * (mini ? 1.25 : Math.min(2, window.devicePixelRatio || 1.5))) / base.width,
          Math.sqrt(14_000_000 / (base.width * base.height)),
        );
        const viewport = page.getViewport({ scale });
        node.width = Math.ceil(viewport.width);
        node.height = Math.ceil(viewport.height);
        task = page.render({ canvas: node, viewport });
        await task.promise;
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
      task?.cancel();
    };
  }, [pdf, num, width, ready, mini]);
  return error ? (
    <span>Не удалось показать страницу {num}</span>
  ) : (
    <canvas ref={canvas} aria-label={"Страница " + num} style={{ width, height: "auto" }} />
  );
}

function Spreadsheet({ sheets, zoom }: { sheets: Sheet[]; zoom: number }) {
  const [tab, setTab] = useState(0);
  const [start, setStart] = useState(0);
  const sheet = sheets[tab],
    total = sheet.layout ? sheet.layout.y.length - 1 : sheet.rows.length;
  return (
    <div className={s.book}>
      <div className={s.tabs}>
        {sheets.map((v, i) => (
          <button
            key={v.name}
            aria-pressed={tab === i}
            onClick={() => {
              setTab(i);
              setStart(0);
            }}
          >
            {v.name}
          </button>
        ))}
      </div>
      {total > 100 && (
        <div className={s.controls}>
          <Tool
            icon="prev"
            label="Предыдущие строки"
            disabled={!start}
            onClick={() => setStart(start - 100)}
          />
          {start + 1}–{Math.min(total, start + 100)} из {total}
          <Tool
            icon="next"
            label="Следующие строки"
            disabled={start + 100 >= total}
            onClick={() => setStart(start + 100)}
          />
        </div>
      )}
      {sheet.simplified && (
        <small role="status">
          Упрощённый просмотр. Для просмотра исходного оформления и рисунков скачайте файл.
        </small>
      )}
      {total ? (
        <SheetPage key={tab + "-" + start} sheet={sheet} start={start} zoom={zoom} />
      ) : (
        <p>Лист пуст</p>
      )}
    </div>
  );
}

function docPixels(value: string) {
  const m = /^(\d+(?:\.\d+)?)(pt|px)$/.exec(value);
  return m ? Number(m[1]) * (m[2] === "pt" ? 96 / 72 : 1) : 0;
}

async function wordDocument(blob: Blob) {
  const { renderAsync } = await import("docx-preview");
  const doc = document.implementation.createHTMLDocument("");
  const host = doc.createElement("div");
  await renderAsync(blob, host, undefined, {
    useBase64URL: true,
    renderAltChunks: false,
    ignoreFonts: true,
    ignoreHeight: true,
    renderComments: false,
  });
  // Isolate document styles and disable code, links and external resources.
  host
    .querySelectorAll("a,script,iframe,object,embed,link,form,base,meta")
    .forEach((n) => n.replaceWith(...Array.from(n.childNodes)));
  // docx-preview emits physical page margins and table grid widths in points.
  // Measure the detached markup without granting the sandbox access to the app.
  let contentWidth = 0;
  host.querySelectorAll<HTMLElement>("section.docx").forEach((section) => {
    const margins = docPixels(section.style.paddingLeft) + docPixels(section.style.paddingRight);
    let pageWidth = docPixels(section.style.width) || 794;
    section.querySelectorAll("table").forEach((table) => {
      const gridWidth = Array.from(
        table.querySelectorAll<HTMLTableColElement>(":scope > colgroup > col"),
      ).reduce((w, col) => w + docPixels(col.style.width), 0);
      pageWidth = Math.max(
        pageWidth,
        margins + Math.max(gridWidth, docPixels(table.style.width)) + docPixels(table.style.marginLeft),
      );
    });
    section.style.width = Math.ceil(Math.min(pageWidth, 8192)) + "px";
    contentWidth = Math.max(contentWidth, Math.min(pageWidth, 8192));
  });
  // Reserve room for the vertical scrollbar and fractional point rounding.
  const width = Math.ceil(contentWidth || 794) + 24;
  const html =
    '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:"><style>body{margin:0}.docx-wrapper{padding:0!important;background:transparent!important}section.docx{box-shadow:none!important;margin:0 auto 10px!important}</style></head><body>' +
    host.innerHTML +
    "</body></html>";
  return { html, width };
}

type Props = {
  fileUrl: (id: string) => string;
  item: Item;
  path: Item[];
  files: Item[];
  open: (t: Item) => void;
  go: (id: string | null) => void;
  close: () => void;
};
export default function Viewer({ item, path, files, open, go, close, fileUrl }: Props) {
  const dialog = useRef<HTMLDialogElement>(null),
    stage = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(() => window.innerWidth >= 700);
  const [full, setFull] = useState(false);
  const [page, setPage] = useState(1);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [sheets, setSheets] = useState<Sheet[]>();
  const [word, setWord] = useState<{ html: string; width: number }>();
  const [image, setImage] = useState("");
  const [text, setText] = useState<string>();
  const [problem, setProblem] = useState("");
  const [zoom, setZoom] = useState<number | "width" | "fit">("width");
  const [area, setArea] = useState({ w: 700, h: 700 });
  const [ratio, setRatio] = useState(1.414);
  const [native, setNative] = useState("");
  const ext = extension(item.name),
    url = fileUrl(item.id);
  const total = pdf?.numPages ?? 1;
  const naturalWidth = word?.width ?? 780;
  const width =
    typeof zoom === "number"
      ? zoom * naturalWidth
      : zoom === "fit"
        ? Math.min(area.w, area.h / ratio)
        : word
          ? area.w
          : Math.min(area.w, 1220);
  const scale = width / naturalWidth;
  const sheetZoom = typeof zoom === "number" ? zoom : 1;
  const ready = pdf || word || sheets || image || text !== undefined || native;

  useEffect(() => {
    const el = dialog.current!,
      view = stage.current!;
    el.showModal();
    const observer = new ResizeObserver(([entry]) =>
      setArea({
        w: Math.max(200, Math.floor(entry.contentRect.width) - 2),
        h: Math.max(220, entry.contentRect.height - 4),
      }),
    );
    observer.observe(view);
    const changed = () => setFull(document.fullscreenElement === el.firstElementChild);
    document.addEventListener("fullscreenchange", changed);
    return () => {
      observer.disconnect();
      document.removeEventListener("fullscreenchange", changed);
      el.close();
    };
  }, []);
  useEffect(() => {
    let live = true;
    stage.current?.scrollTo(0, 0);
    if (pdf)
      void pdf
        .getPage(page)
        .then((p) => {
          const v = p.getViewport({ scale: 1 });
          if (live) setRatio(v.height / v.width);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [pdf, page]);
  useEffect(() => {
    const ctl = new AbortController();
    let tmp = "",
      stopPdf: (() => void) | undefined,
      worker: Worker | undefined,
      timer: number | undefined;
    async function load() {
      const images: Record<string, string> = {
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        png: "image/png",
        gif: "image/gif",
        webp: "image/webp",
        bmp: "image/bmp",
      };
      if (!images[ext] && !["xlsx", "xls", "docx", "csv", "txt", "pdf"].includes(ext))
        throw Error("Для этого формата доступно скачивание оригинала.");
      const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      if (!r.ok || !r.headers.get("content-type")?.startsWith("application/octet-stream"))
        throw Error("Не удалось получить документ. Обновите список файлов.");
      const blob = await r.blob();
      if (ctl.signal.aborted) return;
      if (blob.size !== item.size) throw Error("Получен неполный файл.");
      if (images[ext]) {
        tmp = URL.createObjectURL(blob.slice(0, blob.size, images[ext]));
        setImage(tmp);
        return;
      }
      if (ext === "txt") {
        if (blob.size > 5_000_000) throw Error("Для больших текстовых файлов доступно скачивание.");
        setText(await blob.text());
        return;
      }
      if (ext === "pdf") {
        if (!(await blob.slice(0, 1024).text()).includes("%PDF-")) throw Error("Некорректный PDF.");
        try {
          const lib = await import("pdfjs-dist");
          const data = await blob.arrayBuffer();
          if (ctl.signal.aborted) return;
          worker = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" });
          const engine = lib.PDFWorker.create({ port: worker });
          const task = lib.getDocument({
            data,
            worker: engine,
            isEvalSupported: false,
            useWasm: false,
            useWorkerFetch: false,
          });
          stopPdf = () => {
            void task.destroy().catch(() => {});
            engine.destroy();
          };
          const result = await Promise.race([
            task.promise,
            new Promise<never>((_, reject) => {
              const failed = () => reject(new Error("PDF worker unavailable"));
              worker!.onerror = failed;
              timer = window.setTimeout(failed, 30000);
            }),
          ]).finally(() => window.clearTimeout(timer));
          if (!ctl.signal.aborted) setPdf(result);
        } catch {
          stopPdf?.();
          stopPdf = undefined;
          worker?.terminate();
          if (!ctl.signal.aborted) {
            tmp = URL.createObjectURL(blob.slice(0, blob.size, "application/pdf"));
            setNative(tmp);
          }
        }
        return;
      }
      const bytes = await blob.arrayBuffer();
      if (ctl.signal.aborted) return;
      worker = new Worker(new URL("./office.worker.ts", import.meta.url), { type: "module" });
      const result = await new Promise<Parsed>((resolve, reject) => {
        const failed = () => reject(Error("Не удалось обработать документ. Скачайте оригинал."));
        timer = window.setTimeout(failed, 25000);
        worker!.onerror = failed;
        worker!.onmessage = ({ data }) => {
          if (data && typeof data === "object" && (data.word || data.sheets || data.error)) resolve(data);
        };
        worker!.postMessage({ bytes, ext }, [bytes]);
      }).finally(() => {
        worker?.terminate();
        window.clearTimeout(timer);
      });
      if (ctl.signal.aborted) return;
      if (result.error) throw Error(result.error);
      if (result.word) setWord(await wordDocument(blob));
      if (result.sheets) setSheets(result.sheets);
    }
    load().catch((e) => {
      if (!ctl.signal.aborted)
        setProblem(
          e instanceof Error && e.message.length < 120
            ? e.message
            : "Не удалось показать файл. Скачайте оригинал.",
        );
    });
    return () => {
      ctl.abort();
      stopPdf?.();
      worker?.terminate();
      window.clearTimeout(timer);
      if (tmp) URL.revokeObjectURL(tmp);
    };
  }, [ext, item.size, url]);
  function turn(n: number) {
    setPage(Math.min(Math.max(1, n), total));
    if (window.innerWidth < 700) setSide(false);
  }
  async function expand() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await dialog.current!.firstElementChild!.requestFullscreen();
    } catch {
      setFull((v) => !v);
      setSide(false);
    }
  }
  return (
    <dialog
      className={s.viewer}
      ref={dialog}
      aria-label={item.name}
      aria-modal="true"
      data-full={full}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") turn(page - 1);
        if (e.key === "ArrowRight") turn(page + 1);
      }}
    >
      <div className={s.reader}>
        <header className={s.head}>
          <Tool icon="back" label="К документам" onClick={close} />
          <PawIcon item={item} size={36} />
          <div>
            <strong>{item.name}</strong>
            <nav aria-label="Расположение файла">
              <button onClick={() => go(null)}>Заказы</button>
              {path.slice(-2).map((t) => (
                <button key={t.id} onClick={() => go(t.id)}>
                  <Icon kind="next" />
                  {t.name}
                </button>
              ))}
            </nav>
          </div>
          <ButtonLink
            variant="primary"
            className={s.download}
            href={url}
            download={item.name}
            prefetch={false}
            aria-label="Скачать файл"
          >
            <Icon kind="download" />
            <span>Скачать</span>
          </ButtonLink>
          <Tool icon="x" label="Закрыть просмотр" onClick={close} />
        </header>
        <div className={s.toolbar}>
          <Tool icon="panel" label="Страницы и файлы" active={side} onClick={() => setSide(!side)} />
          <div className={s.controls}>
            {pdf && (
              <>
                <Tool
                  icon="prev"
                  label="Предыдущая страница"
                  disabled={page <= 1}
                  onClick={() => turn(page - 1)}
                />
                <span aria-live="polite">
                  {page} / {total}
                </span>
                <Tool
                  icon="next"
                  label="Следующая страница"
                  disabled={page >= total}
                  onClick={() => turn(page + 1)}
                />
              </>
            )}
            {ready && !native && (
              <>
                <Tool
                  icon="minus"
                  label="Уменьшить"
                  disabled={(sheets ? sheetZoom : scale) <= 0.25}
                  onClick={() => setZoom(Math.max(0.25, (sheets ? sheetZoom : scale) - 0.15))}
                />
                <span>{Math.round((sheets ? sheetZoom : scale) * 100)}%</span>
                <Tool
                  icon="plus"
                  label="Увеличить"
                  disabled={(sheets ? sheetZoom : scale) >= 3}
                  onClick={() => setZoom(Math.min(3, (sheets ? sheetZoom : scale) + 0.15))}
                />
                <Tool
                  icon="width"
                  label={sheets ? "Исходный масштаб" : "По ширине"}
                  active={zoom === "width"}
                  onClick={() => setZoom("width")}
                />
                {(pdf || image) && (
                  <Tool icon="fit" label="Целиком" active={zoom === "fit"} onClick={() => setZoom("fit")} />
                )}
              </>
            )}
          </div>
          <div className={s.controls}>
            <small>{sizeLabel(item.size)}</small>
            <Tool
              icon={full ? "shrink" : "full"}
              label={full ? "Обычный вид" : "На весь экран"}
              onClick={expand}
            />
          </div>
        </div>
        <div className={s.readerBody}>
          {side && (
            <div className={s.side}>
              {pdf && total > 1 && (
                <>
                  <h3>Страницы</h3>
                  {Array.from(
                    { length: Math.min(total, 100) },
                    (_, i) => i + 1 + Math.min(Math.max(0, page - 50), Math.max(0, total - 100)),
                  ).map((n) => (
                    <button
                      key={n}
                      aria-label={"Страница " + n}
                      aria-current={n === page}
                      className={s.mini}
                      onClick={() => turn(n)}
                    >
                      <PdfPage pdf={pdf} num={n} width={88} mini />
                      {n}
                    </button>
                  ))}
                </>
              )}
              <h3>Файлы в папке</h3>
              {files.map((f) => (
                <button key={f.id} onClick={() => open(f)} aria-current={f.id === item.id}>
                  <PawIcon item={f} size={25} />
                  {f.name}
                </button>
              ))}
            </div>
          )}
          <div className={s.stage} ref={stage}>
            {problem ? (
              <div role="alert" className={s.blank}>
                <PawIcon item={item} size={54} />
                {problem}
                <a href={url} download={item.name}>
                  Скачать оригинал
                </a>
              </div>
            ) : !ready ? (
              <p role="status">Открываем документ…</p>
            ) : native ? (
              <iframe title={item.name} src={native} />
            ) : sheets ? (
              <Spreadsheet sheets={sheets} zoom={sheetZoom} />
            ) : (
              <div className={s.paper} style={{ width, height: word ? area.h : undefined }}>
                {pdf && <PdfPage key={page} pdf={pdf} num={page} width={width} />}
                {image && (
                  // Local object URLs must stay in this browser.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={image}
                    alt={item.name}
                    onError={() => setProblem("Не удалось открыть изображение.")}
                    onLoad={(e) => setRatio(e.currentTarget.naturalHeight / e.currentTarget.naturalWidth)}
                  />
                )}
                {word && (
                  <iframe
                    title={item.name}
                    sandbox=""
                    srcDoc={word.html}
                    style={{
                      width: word.width,
                      height: area.h / scale,
                      transformOrigin: "top left",
                      transform: "scale(" + scale + ")",
                    }}
                  />
                )}
                {text !== undefined && <pre style={{ fontSize: 16 * scale }}>{text}</pre>}
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
