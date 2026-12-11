import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { readCatalogPhotos } from "@/lib/products/catalog-photos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const auth = await createClient();
  const {data: {user}, error} = await auth.auth.getUser();
  if (error || !user) return NextResponse.json({error: "Требуется вход"}, {status: 401});
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object" ? (body as {codes?: unknown}).codes : null;
  if (!Array.isArray(values) || !values.length || values.length > 80 ||
      !values.every(code => typeof code === "string" && code.length <= 120 && /^[\p{L}\p{N}_. -]+$/u.test(code))) {
    return NextResponse.json({error: "Некорректный список ЕНОТ"}, {status: 400});
  }
  try {
    const photos = await readCatalogPhotos([...new Set<string>(values)]);
    return NextResponse.json({photos}, {headers: {"Cache-Control": "private, no-store"}});
  } catch {
    return NextResponse.json({error: "Фотографии временно недоступны"}, {status: 503});
  }
}
