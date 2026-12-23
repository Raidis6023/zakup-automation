// The keys are unique per table. PostgREST may return fewer than the
// requested number of rows, and an unordered OFFSET can skip entire offers.
const keys = {
  products: "id",
  yandex_products: "id",
  yandex_orders: "order_id",
  yandex_sales_sync_runs: "id",
  yandex_returns: "return_id",
  yandex_order_items: "item_key",
  yandex_return_items: "item_key",
} as const;

export async function readSyncRows<T>(
  baseUrl: string,
  secretKey: string,
  table: keyof typeof keys,
  select: string,
  filters: Record<string, string> = {},
): Promise<T[]> {
  const key = keys[table];
  const url = new URL(`${baseUrl}/rest/v1/${table}`);
  for (const [field, value] of Object.entries(filters)) url.searchParams.set(field, value);
  url.searchParams.set("select", Array.from(new Set([...select.split(","), key])).join(","));
  url.searchParams.set("order", key + ".asc");
  url.searchParams.set("limit", "1000");
  const result: T[] = [];
  const seen = new Set<string>();
  let expected: number | undefined;
  for (;;) {
    const response = await fetch(url, {
      headers: {
        apikey: secretKey,
        Authorization: "Bearer " + secretKey,
        Accept: "application/json",
        ...(result.length ? {} : { Prefer: "count=exact" }),
      },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Supabase ${table}: HTTP ${response.status}`);
    if (!result.length) {
      const count = response.headers.get("content-range")?.split("/")[1];
      if (count && /^\d+$/.test(count)) expected = Number(count);
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Некорректный ответ ${table}`);
    let cursor = "";
    for (const row of rows) {
      const id = row?.[key];
      if ((typeof id !== "string" && !Number.isSafeInteger(id)) || !id || seen.has(String(id))) {
        throw new Error(`Нет уникального ключа ${table}.${key}`);
      }
      cursor = String(id);
      seen.add(cursor);
      result.push(row);
    }
    if (result.length === expected || (!rows.length && expected === undefined)) return result;
    if (!rows.length || (expected !== undefined && result.length > expected)) {
      throw new Error(`Количество строк ${table} изменилось при чтении`);
    }
    url.searchParams.set(key, "gt." + cursor);
  }
}
