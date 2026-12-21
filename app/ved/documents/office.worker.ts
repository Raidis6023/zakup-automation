import { unzipSync } from "fflate";

export type Sheet = { name: string; rows: string[][] };
export type Parsed = { sheets?: Sheet[]; word?: boolean; error?: string };

// Inspect Office containers before handing them to a parser. Do not unpack
// any entries here. Limit declared expansion, including embedded media.
self.onmessage = async ({ data }: { data: { ext: string; bytes: ArrayBuffer } }) => {
  try {
    const { ext, bytes } = data;
    if (ext === "xlsx" || ext === "docx") {
      let total = 0,
        entries = 0;
      unzipSync(new Uint8Array(bytes), {
        filter: (entry) => {
          total += entry.originalSize;
          if (total > 100_000_000 || ++entries > 5000) throw Error();
          return false;
        },
      });
    }
    if (ext === "docx") {
      self.postMessage({ word: true });
      return;
    }
    const xlsx = await import("xlsx");
    const book = xlsx.read(bytes, { type: "array", cellHTML: false, cellFormula: false, cellText: true });
    let remaining = 250000;
    const sheets: Sheet[] = book.SheetNames.flatMap((name, i) => {
      if (book.Workbook?.Sheets?.[i]?.Hidden) return [];
      const sheet = book.Sheets[name];
      if (!sheet["!ref"]) return [{ name, rows: [] }];
      const range = xlsx.utils.decode_range(sheet["!ref"]);
      remaining -= (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1);
      if (remaining < 0 || range.e.r - range.s.r > 50000 || range.e.c - range.s.c > 1000) throw Error();
      return [
        {
          name,
          rows: xlsx.utils.sheet_to_json<string[]>(sheet, {
            header: 1,
            raw: false,
            defval: "",
            blankrows: true,
          }),
        },
      ];
    });
    if (!sheets.length) throw Error();
    self.postMessage({ sheets });
  } catch {
    self.postMessage({ error: "Документ повреждён, защищён паролем или слишком велик для просмотра." });
  }
};
