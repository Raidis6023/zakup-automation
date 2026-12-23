import { workScope } from "@/lib/workspace/server";
import { NextRequest, NextResponse } from "next/server";
import { skuListUser } from "@/lib/sku-list/server";
import { addLinkedProductPhotos, readCatalogCardPhotos, readCatalogPhotos } from "@/lib/products/catalog-photos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!await skuListUser()) return NextResponse.json({error: "Требуется вход"}, {status: 401});
  const body: unknown = await request.json().catch(() => null);
  const input = body && typeof body === "object" ? body as { codes?: unknown; items?: unknown } : {};
  const byItem = input.items !== undefined;
  const values = byItem ? input.items : input.codes;
  const format = byItem ? /^(?:ozon|wildberries|yandex_market):[^\p{Cc}]{1,160}$/u : /^[\p{L}\p{N}_. -]{1,120}$/u;
  if (!Array.isArray(values) || !values.length || values.length > 80 ||
      !values.every(value => typeof value === "string" && format.test(value))) {
    return NextResponse.json({error: "Некорректный список артикулов"}, {status: 400});
  }
  try {
    const keys = [...new Set<string>(values)];
    const {market}=await workScope();
    if(market && (!byItem || keys.some(key=>!key.startsWith(market+":")))) return NextResponse.json({error:"Недостаточно прав"},{status:403});
    const photos = byItem ? await readCatalogCardPhotos(keys) : await readCatalogPhotos(keys);
    if (market) {
      // Preserve exact card photos even when the shared catalog is temporarily unavailable.
      await addLinkedProductPhotos(market, keys, photos).catch(() => {});
    }
    return NextResponse.json({photos}, {headers: {"Cache-Control": "private, no-store"}});
  } catch {
    return NextResponse.json({error: "Фотографии временно недоступны"}, {status: 503});
  }
}
