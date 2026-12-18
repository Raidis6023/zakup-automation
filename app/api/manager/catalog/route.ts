import { financeAccess } from "@/lib/yandex/finance-access";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  let db;
  try {
    db = await financeAccess();
  } catch (error) {
    const denied = error instanceof Error && /Недостаточно прав|Требуется авторизация/.test(error.message);
    return Response.json({ error: "Не удалось открыть справочник." }, { status: denied ? 403 : 503, headers });
  }

  // A WB-only report still needs the Ozon name. Do not load Ozon financials for it.
  const names = new Map<string, string>();
  let catalogIncomplete = false;
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from("products").select("master_code,name")
      .not("master_code", "is", null).not("name", "is", null)
      .order("id").range(offset, offset + 999);
    if (error || !data) { catalogIncomplete = true; break; }
    for (const product of data) {
      const code = product.master_code?.trim();
      if (code && product.name && !names.has(code)) names.set(code, product.name);
    }
    if (data.length < 1000) break;
  }

  return Response.json({ names: Object.fromEntries(names), catalogIncomplete }, { headers });
}
