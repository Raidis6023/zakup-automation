export type Quote = { id: number; name: string; text: string };
export type Mention = {id:string; name:string; offset:number};
export type Draft = { body: string; quote: Quote | null; mentions?:Mention[] };

const empty: Draft = { body: "", quote: null };

export function readDraft(key: string): Draft {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || typeof value.body !== "string") return empty;
    const quote = value.quote;
    return {
      body: value.body.slice(0, 4000),
      mentions:Array.isArray(value.mentions)?value.mentions.filter((m:Mention)=>m&&typeof m.name==="string"&&Number.isInteger(m.offset)&&typeof m.id==="string"):[],
      quote: quote && Number.isSafeInteger(quote.id) && quote.id > 0
        && typeof quote.name === "string" && typeof quote.text === "string"
        ? { id: quote.id, name: quote.name.slice(0, 200), text: quote.text.slice(0, 180) } : null,
    };
  } catch {
    return empty;
  }
}

export function saveDraft(key: string, value: Draft) {
  try {
    if (value.body || value.quote) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    // The in-memory draft still works when browser storage is unavailable.
  }
}

const photoTypes: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
};

export function clipboardPhoto(data: DataTransfer): File | null {
  for (const item of data.items) {
    const extension = photoTypes[item.type];
    if (item.kind !== "file" || !extension) continue;
    const image = item.getAsFile();
    if (image) return new File([image], "Фото из буфера." + extension, { type: item.type });
  }
  return null;
}
