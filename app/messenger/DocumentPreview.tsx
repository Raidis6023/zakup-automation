"use client";
import { useState, useEffect } from "react";
import { Modal, type Client } from "./Hub";
import { bucket } from "./attachment";
import s from "./messenger.module.css";

export function DocumentPreview({
  name,
  path,
  client,
  close,
  download,
}: {
  name: string;
  path: string;
  client: Client;
  close: () => void;
  download: () => void;
}) {
  const [error, E] = useState(""),
    [pdf, P] = useState(""),
    [text, T] = useState(""),
    [rows, R] = useState<string[][]>();
  useEffect(() => {
    let live = true;
    let url = "";
    async function load() {
      try {
        const { data, error } = await client.storage.from(bucket).download(path);
        if (!data || error || data.size > 10 * 1024 * 1024) throw Error();
        if (!live) return;
        if (/\.pdf$/i.test(name)) {
          if ((await data.slice(0, 5).text()) !== "%PDF-") throw Error();
          if (!live) return;
          url = URL.createObjectURL(data.slice(0, data.size, "application/pdf"));
          P(url);
          return;
        }
        const { read, utils, CFB } = await import("xlsx");
        const bytes = new Uint8Array(await data.arrayBuffer());
        if (!live) return;
        if (/\.docx$/i.test(name)) {
          const archive = CFB.read(bytes, { type: "array" });
          const xml = CFB.find(archive, "/word/document.xml")?.content;
          if (!xml || xml.length > 5000000) throw Error();
          const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), "application/xml");
          const body = Array.from(doc.getElementsByTagNameNS("*", "p"))
            .slice(0, 500)
            .map((p) =>
              Array.from(p.getElementsByTagNameNS("*", "t"))
                .map((n) => n.textContent)
                .join(""),
            )
            .join("\n");
          if (!body) throw Error();
          T(body.slice(0, 50000));
          return;
        }
        const book = read(bytes, {
          type: "array",
          sheetRows: 100,
          sheets: 0,
          cellFormula: false,
          cellHTML: false,
        });
        const sheet = book.Sheets[book.SheetNames[0]];
        const region = utils.decode_range(sheet["!ref"] || "A1");
        region.e.c = Math.min(region.e.c, region.s.c + 19);
        region.e.r = Math.min(region.e.r, region.s.r + 99);
        R(utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, range: region, defval: "" }));
      } catch {
        if (live) E("Предпросмотр недоступен. Скачайте оригинал.");
      }
    }
    void load();
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [name, path, client]);
  return (
    <Modal wide title={name} close={close}>
      {error ? (
        <small role="alert">{error}</small>
      ) : pdf ? (
        <iframe aria-label={name} className={s.pdf} src={pdf} />
      ) : text ? (
        <>
          <small>Текст документа без оформления · до 500 абзацев</small>
          <div className={s.doc}>{text}</div>
        </>
      ) : rows ? (
        <>
          <small>Первый лист · до 100 строк и 20 столбцов</small>
          <div className={s.doc}>
            <table>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => (
                      <td key={j}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <small>Загрузка…</small>
      )}
      <button type="button" onClick={download}>
        Скачать оригинал
      </button>
    </Modal>
  );
}
