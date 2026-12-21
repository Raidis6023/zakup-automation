import type { Change, Snapshot } from "@/lib/ved-documents/model";
export const endpoint = "/api/ved-documents";
export const fileUrl = (id: string) => endpoint + "?id=" + encodeURIComponent(id);
async function call(init?: RequestInit) {
  const response = await fetch(endpoint, { cache: "no-store", ...init });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error(response.status === 413 ? "Файл слишком большой." : "Проверьте подключение и вход в ПАНДУ.");
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Не удалось выполнить действие.");
  return data;
}
export function loadDrive(signal: AbortSignal): Promise<Snapshot> {
  return call({ signal });
}
export function change(data: Change) {
  return call({
    method: "POST",
    headers: { "x-panda-drive": "1", "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}
export function upload(file: File, parent: string | null) {
  return call({
    method: "POST",
    headers: {
      "x-panda-drive": "1",
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent(file.name),
      "x-file-size": String(file.size),
      "x-folder": parent || "",
    },
    body: file,
  });
}
