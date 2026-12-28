export const MAX_FILE = 100 * 1024 * 1024;
export const DIRECT_UPLOAD = 6 * 1024 * 1024;
export const MAX_PREVIEW = 25 * 1024 * 1024;
export const formats = [
  "pdf",
  "docx",
  "xlsx",
  "xls",
  "csv",
  "txt",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "zip",
  "rar",
  "7z",
  "doc",
  "ppt",
  "pptx",
  "tif",
  "tiff",
  "bmp",
  "rtf",
];
export const accept = formats.map((x) => "." + x).join(",");
export const extension = (name: string) =>
  name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
export const validName = (name: string) =>
  name.length > 0 &&
  name.length <= 220 &&
  name !== "." &&
  name !== ".." &&
  !/[\\/:*?"<>|\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) &&
  !name.endsWith(".");
export function fileError(name: string, size: number) {
  if (!validName(name)) return "Проверьте название файла. Допустимо до 220 знаков.";
  if (!formats.includes(extension(name))) return "Формат файла не поддерживается.";
  if (size <= 0) return "Нельзя загрузить пустой файл.";
  if (size > MAX_FILE) return "Размер одного файла не должен превышать 100 МБ.";
  return "";
}
export type Item = {
  id: string;
  name: string;
  parent: string | null;
  size: number | null;
  added: string | null;
  updated: string;
  trashed: boolean;
  purging?: boolean;
  star: boolean;
};
export type Snapshot = { items: Item[]; canEdit: boolean };
export type Action = "folder" | "move" | "rename" | "star" | "unstar" | "trash" | "restore" | "purge";
export type Change = { op: Action; id?: string; version?: string; name?: string; parent?: string | null };
export function sizeLabel(bytes: number | null) {
  if (bytes === null) return "—";
  if (bytes < 1024) return bytes + " Б";
  return (
    Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(
      bytes < 1048576 ? bytes / 1024 : bytes / 1048576,
    ) + (bytes < 1048576 ? " КБ" : " МБ")
  );
}
export function trail(index: Map<string, Item>, id: string | null) {
  const result: Item[] = [];
  while (id && result.length < index.size) {
    const it = index.get(id);
    if (!it) break;
    result.push(it);
    id = it.parent;
  }
  return result.reverse();
}
export function rows(
  items: Item[],
  parent: string | null,
  scope: "folder" | "stars" | "trash",
  query: string,
  sort: "name" | "size" | "added",
  direction: number,
) {
  const search = query.toLocaleLowerCase().trim();
  return items
    .filter(
      (x) =>
        (scope === "trash"
          ? x.trashed
          : !x.trashed && (scope === "stars" ? x.star : !!search || x.parent === parent)) &&
        x.name.toLocaleLowerCase().includes(search),
    )
    .sort((a, b) => {
      const byName = a.name.localeCompare(b.name, "ru", { numeric: true, sensitivity: "base" });
      if ((a.size === null) !== (b.size === null)) return a.size === null ? -1 : 1;
      if (sort === "added") {
        // Unknown dates go last in either direction within each group.
        if (!a.added || !b.added) return Number(!a.added) - Number(!b.added) || byName;
        return direction * (Date.parse(a.added) - Date.parse(b.added) || byName);
      }
      const diff = sort === "size" ? (a.size ?? 0) - (b.size ?? 0) : byName;
      return direction * (diff || byName);
    });
}
