import { unzipSync } from "fflate";
import { workbookLayout, type Sheet } from "./workbook-layout";
import type { Workbook } from "exceljs";

export type { Sheet } from "./workbook-layout";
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
    const book = xlsx.read(bytes, { type: "array", cellHTML: false, cellFormula: true, cellText: true });
    let remaining = 250000;
    const sheets: Sheet[] = [];
    // Keep SheetJS's formatted display values (including cached formulas).
    // Validate the cell budget before opening the OOXML drawing and style model.
    for (const [i, name] of book.SheetNames.entries()) {
      if (book.Workbook?.Sheets?.[i]?.Hidden) continue;
      const sheet = book.Sheets[name];
      if (!sheet["!ref"]) {
        sheets.push({ name, rows: [] });
        continue;
      }
      const range = xlsx.utils.decode_range(sheet["!ref"]);
      range.s = { r: 0, c: 0 };
      remaining -= (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1);
      if (remaining < 0 || range.e.r - range.s.r > 50000 || range.e.c - range.s.c > 1000) throw Error();
      const formulas:Record<string,string>={},numeric:Record<string,number>={};
      for(const address of Object.keys(sheet)){
        if(!/^[A-Z]+[1-9][0-9]*$/.test(address))continue;
        const cell=sheet[address];
        if(cell.f)formulas[address]="="+cell.f;
        if(cell.t==="n"&&Number.isFinite(cell.v))numeric[address]=cell.v;
      }
      sheets.push({
        name,formulas,numeric,
        rows: xlsx.utils.sheet_to_json<string[]>(sheet, {
          range,
          header: 1,
          raw: false,
          defval: "",
          blankrows: true,
        }),
      });
    }
    if (!sheets.length) throw Error();
    if (ext === "xlsx") {
      const workbook: Workbook | undefined = await import("exceljs")
        .then((Excel) => new Excel.default.Workbook().xlsx.load(bytes))
        .catch(() => undefined);
      for (const sheet of sheets) {
        const raw = book.Sheets[sheet.name];
        try {
          if (!workbook) throw Error();
          const range = xlsx.utils.decode_range(raw["!ref"] ?? "A1");
          sheet.layout = workbookLayout(workbook, sheet.name, range, raw["!merges"] ?? []);
        } catch {
          sheet.simplified = true;
        }
      }
    }
    self.postMessage({ sheets });
  } catch {
    self.postMessage({ error: "Документ повреждён, защищён паролем или слишком велик для просмотра." });
  }
};
