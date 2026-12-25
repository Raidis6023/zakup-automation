import type { Cell, Workbook, IAnchor, Color, Border } from "exceljs";
import type { CSSProperties } from "react";
import type { Range } from "xlsx";

type Picture = { blob: Blob; left: number; top: number; width: number; height: number };
export type Layout = {
  x: number[];
  y: number[];
  styles: Record<number, CSSProperties>;
  pictures: Picture[];
  merges: Range[];
};
export type Sheet = {
  name: string;
  rows: string[][];
  formulas?: Record<string,string>; numeric?:Record<string,number>;
  layout?: Layout;
  simplified?: boolean;
};

function color(value?: Partial<Color>) {
  const rgb = value?.argb;
  if (rgb && /^(?:[\da-f]{2})?[\da-f]{6}$/i.test(rgb)) return "#" + rgb.slice(-6);
  if (value?.theme === 0) return "#ffffff";
  if (value?.theme === 1) return "#000000";
}
function line(border?: Partial<Border>) {
  if (!border?.style) return;
  const style =
    border.style === "double"
      ? "double"
      : border.style === "dotted"
        ? "dotted"
        : /dash/i.test(border.style)
          ? "dashed"
          : "solid";
  const width = /double|thick/.test(border.style) ? 3 : /medium/.test(border.style) ? 2 : 1;
  return width + "px " + style + " " + (color(border.color) ?? "#111");
}
function cellStyle(cell: Cell) {
  const { font, alignment, fill, border } = cell;
  const style: CSSProperties = {};
  if (font) {
    if (font.bold) style.fontWeight = 700;
    if (font.italic) style.fontStyle = "italic";
    if (font.underline) style.textDecoration = "underline";
    if (font.size) style.fontSize = (Math.min(font.size, 160) * 96) / 72;
    if (font.name && /^[\p{L}\d -]{1,60}$/u.test(font.name))
      style.fontFamily = '"' + font.name + '", Arial, sans-serif';
    const ink = color(font.color);
    if (ink) style.color = ink;
  }
  if (fill?.type === "pattern" && fill.pattern === "solid") style.backgroundColor = color(fill.fgColor);
  const h = alignment?.horizontal;
  if (h === "center" || h === "centerContinuous") style.textAlign = "center";
  else if (h === "right" || (!h && typeof cell.value === "number")) style.textAlign = "right";
  if (alignment?.vertical === "middle") style.justifyContent = "center";
  if (alignment?.vertical === "top") style.justifyContent = "flex-start";
  if (alignment?.wrapText) style.whiteSpace = "pre-wrap";
  if (border) {
    if (border.top) style.borderTop = line(border.top);
    if (border.bottom) style.borderBottom = line(border.bottom);
    if (border.left) style.borderLeft = line(border.left);
    if (border.right) style.borderRight = line(border.right);
  }
  return style;
}
function offsets(n: number, size: (i: number) => number) {
  const values = [0];
  for (let i = 0; i < n; i++) values.push(values[i] + Math.max(0, Math.min(4096, Math.round(size(i)))));
  return values;
}

// DrawingML offsets are in EMUs. ExcelJS's fractional row/col getters use
// approximations which shift pictures when a worksheet has custom row heights.
function point(anchor: IAnchor, x: number[], y: number[]) {
  const left = x[anchor.nativeCol] + anchor.nativeColOff / 9525;
  const top = y[anchor.nativeRow] + anchor.nativeRowOff / 9525;
  return { left, top };
}
export function workbookLayout(book: Workbook, name: string, range: Range, merges: Range[]): Layout {
  const sheet = book.getWorksheet(name);
  if (!sheet) throw Error("Missing worksheet");
  const drawings = sheet.getImages();
  const styles: Layout["styles"] = {};
  const pictures: Picture[] = [];
  let cols = range.e.c + 1,
    rows = range.e.r + 1;
  for (const { range: r } of drawings) {
    cols = Math.max(cols, r.tl.nativeCol + 1, (r.br?.nativeCol ?? 0) + 1);
    rows = Math.max(rows, r.tl.nativeRow + 1, (r.br?.nativeRow ?? 0) + 1);
  }
  if (cols > 1001 || rows > 50001 || cols * rows > 250000 || drawings.length > 5000)
    throw Error("Large worksheet");
  const x = offsets(cols, (i) => {
    const col = sheet.getColumn(i + 1);
    return col.hidden ? 0 : (col.width ?? sheet.properties.defaultColWidth ?? 9.14) * 7;
  });
  const y = offsets(rows, (i) => {
    const row = sheet.getRow(i + 1);
    return row.hidden ? 0 : ((row.height ?? sheet.properties.defaultRowHeight ?? 15) * 96) / 72;
  });
  const media = new Map<number, Blob>();
  for (const drawing of drawings) {
    const r = drawing.range as typeof drawing.range & { ext?: { width: number; height: number } };
    const { left, top } = point(r.tl, x, y);
    if (x[r.tl.nativeCol] === x[r.tl.nativeCol + 1] || y[r.tl.nativeRow] === y[r.tl.nativeRow + 1]) continue;
    const end = r.br && point(r.br, x, y);
    const width = end ? end.left - left : (r.ext?.width ?? 0);
    const height = end ? end.top - top : (r.ext?.height ?? 0);
    if (
      !Number.isFinite(left + top + width + height) ||
      width <= 0 ||
      height <= 0 ||
      width > 16384 ||
      height > 16384
    )
      continue;
    const id = Number(drawing.imageId);
    let blob = media.get(id);
    if (!blob) {
      const file = book.getImage(id);
      if (!file?.buffer || !/^(?:jpe?g|png|gif|webp|bmp)$/i.test(file.extension)) continue;
      blob = new Blob([new Uint8Array(file.buffer)], {
        type: "image/" + file.extension.toLowerCase().replace(/^jpg$/, "jpeg"),
      });
      media.set(id, blob);
    }
    pictures.push({ left, top, width, height, blob });
  }
  // Retain formatting on empty cells, too. Images are anchored independently of cell values.
  for (let i = 0; i < rows; i++) {
    if (y[i] === y[i + 1]) continue;
    const row = sheet.getRow(i + 1);
    for (let j = 0; j < cols; j++) {
      if (x[j] === x[j + 1]) continue;
      const cell = row.findCell(j + 1);
      if (cell) styles[i * cols + j] = cellStyle(cell);
    }
  }
  return { x, y, pictures, styles, merges };
}
