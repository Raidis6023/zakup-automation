import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { markets, checkWbCoverAccess, readGallery, type Market } from "@/lib/marketplace-cover/gallery";
import { parseWindows } from "@/lib/marketplace-cover/timing";

export const dynamic = "force-dynamic";
const table = "marketplace_cover_tests";
const view = "id,article,gallery,alternate,windows,stopped,next_at,sent,sent_at,error";

async function admin() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return null;
  const db = createAdminClient();
  const { data } = await db.from("app_user_access")
    .select("admin_level,is_blocked").eq("user_id", user.id).maybeSingle();
  if (!data || data.is_blocked || !["admin", "senior_admin"].includes(data.admin_level)) return null;
  return { db, user };
}

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function marketFrom(request: NextRequest) {
  const market = request.nextUrl.searchParams.get("market") as Market;
  return markets.includes(market) ? market : null;
}

function validArticle(market: Market, article: string) {
  return article.length > 0 && article.length <= 255 &&
    (market !== "wildberries" || /^[1-9]\d{0,14}$/.test(article));
}

export async function GET(request: NextRequest) {
  const context = await admin();
  if (!context) return fail("Доступ к управлению фото есть у администратора.", 403);
  const market = marketFrom(request);
  if (!market) return fail("Укажите площадку.");

  if (market === "wildberries" && request.nextUrl.searchParams.get("check") === "content") {
    try {
      await checkWbCoverAccess();
      return NextResponse.json({ ok: true });
    } catch (error) {
      return fail(error instanceof Error ? error.message : "Не удалось проверить доступ к контенту WB.", 502);
    }
  }

  const article = request.nextUrl.searchParams.get("article")?.trim();
  if (article !== undefined) {
    if (!validArticle(market, article)) return fail("Укажите корректный артикул.");
    try {
      const gallery = await readGallery(market, article);
      return NextResponse.json({ primary: gallery.photos[0] });
    } catch (error) {
      return fail(error instanceof Error ? error.message : "Не удалось загрузить фото.", 502);
    }
  }

  const { data, error } = await context.db.from(table).select(view)
    .eq("market", market).order("next_at", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false }).limit(100);
  if (error) return fail("Не удалось загрузить расписание.", 500);
  return NextResponse.json({ tests: data });
}

export async function POST(request: NextRequest) {
  const context = await admin();
  if (!context) return fail("Доступ к управлению фото есть у администратора.", 403);
  const market = marketFrom(request);
  if (!market) return fail("Укажите площадку.");
  if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    const photo = form?.get("photo");
    if (!(photo instanceof File) || !photo.size || photo.size > 4 * 1024 * 1024) {
      return fail("Загрузите файл до 4 МБ.");
    }
    const bytes = Buffer.from(await photo.arrayBuffer());
    const jpeg = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!jpeg && !png) return fail("Поддерживаются изображения JPG и PNG.");
    const bucket = context.db.storage.from("marketplace-cover-tests");
    const path = crypto.randomUUID() + (jpeg ? ".jpg" : ".png");
    const { error } = await bucket.upload(path, bytes, { contentType: jpeg ? "image/jpeg" : "image/png" });
    if (error) return fail("Не удалось загрузить фото B.", 500);
    return NextResponse.json({ url: bucket.getPublicUrl(path).data.publicUrl });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return fail("Некорректный запрос.");

  if (body.action === "stop") {
    if (typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) return fail("Укажите тест.");
    const { data, error } = await context.db.from(table)
      .update({ stopped: true, next_at: new Date().toISOString() })
      .eq("id", body.id).eq("market", market).not("next_at", "is", null)
      .select("id").maybeSingle();
    if (error) return fail("Не удалось остановить тест.", 500);
    if (!data) return fail("Тест уже завершён.", 409);
    return NextResponse.json({ ok: true });
  }

  const article = typeof body.article === "string" ? body.article.trim() : "";
  if (!validArticle(market, article)) return fail("Укажите корректный артикул.");
  let alternate: URL;
  try {
    if (typeof body.alternate !== "string" || body.alternate.length > 2000) throw new Error();
    alternate = new URL(body.alternate);
    if (alternate.protocol !== "https:" || alternate.username || alternate.password) throw new Error();
  } catch {
    return fail("Укажите публичную HTTPS-ссылку на фото B.");
  }

  try {
    const windows = parseWindows(body.windows);
    const gallery = await readGallery(market, article);
    if (body.primary !== gallery.photos[0]) return fail("Главное фото изменилось. Загрузите карточку снова.", 409);
    if (alternate.href === gallery.photos[0]) return fail("Фото B должно отличаться от фото A.");
    if (Date.parse(windows[0].start) <= Date.now()) return fail("Укажите время начала в будущем.");

    const { error } = await context.db.from(table).insert({
      market, article, account: gallery.account, product_id: gallery.id, gallery,
      alternate: alternate.href, windows, next_at: windows[0].start, created_by: context.user.id,
    });
    if (error?.code === "23505") return fail("Для этой карточки уже есть действующее расписание.", 409);
    if (error) return fail("Не удалось сохранить расписание.", 500);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Не удалось сохранить расписание.");
  }
}
