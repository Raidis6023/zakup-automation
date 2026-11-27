import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { publishGallery, readGallery, type Gallery, type Market } from "@/lib/marketplace-cover/gallery";
import { currentSlot, type Window } from "@/lib/marketplace-cover/timing";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type CoverTest = {
  id: string;
  market: Market;
  article: string;
  gallery: Gallery;
  alternate: string;
  windows: Window[];
  stopped: boolean;
  sent: "A" | "B";
  attempted: "A" | "B" | null;
  sent_at: string | null;
};

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== "Bearer " + secret) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const db = createAdminClient();
  const table = "marketplace_cover_tests";
  const now = new Date().toISOString();
  const lease = new Date(Date.now() + 120_000).toISOString();
  const available = "lease_until.is.null,lease_until.lte." + now;
  const { data: candidates, error } = await db.from(table).select("id")
    .lte("next_at", now).or(available).order("next_at").limit(3);
  if (error) return NextResponse.json({ ok: false }, { status: 500 });

  async function processTest(id: string) {
    const { data, error } = await db.from(table).update({ lease_until: lease })
      .eq("id", id).lte("next_at", now).or(available).select().maybeSingle();
    if (error) throw error;
    if (!data) return;

    const test = data as CoverTest;
    const { variant, next } = test.stopped
      ? { variant: "A" as const, next: null }
      : currentSlot(test.windows, new Date().toISOString());
    const change = test.sent !== variant || test.attempted !== null;
    const owned = () => db.from(table).update({ lease_until: null }).eq("id", id).eq("lease_until", lease);
    let result: Record<string, unknown>;

    try {
      if (change) {
        if (!test.sent_at && !test.attempted) {
          const live = await readGallery(test.market, test.article);
          if (live.account !== test.gallery.account || live.id !== test.gallery.id ||
              live.color !== test.gallery.color || live.video !== test.gallery.video ||
              JSON.stringify(live.photos) !== JSON.stringify(test.gallery.photos)) {
            const { error } = await db.from(table).update({
              next_at: null, lease_until: null, error: "Галерея изменилась после настройки. Создайте новый тест.",
            }).eq("id", id).eq("lease_until", lease);
            if (error) throw error;
            return;
          }
        }

        const attempt = await db.from(table).update({ attempted: variant })
          .eq("id", id).eq("lease_until", lease).eq("stopped", test.stopped).select("id").maybeSingle();
        if (attempt.error) throw attempt.error;
        if (!attempt.data) {
          const { error } = await owned();
          if (error) throw error;
          return;
        }
        await publishGallery(test.market, test.gallery, variant === "B" ? test.alternate : test.gallery.photos[0]);
      }
      result = { next_at: next, sent: variant, attempted: null, error: null,
        ...(change ? { sent_at: new Date().toISOString() } : {}) };
    } catch (error) {
      const retry = new Date(Date.now() + 60_000).toISOString();
      result = {
        next_at: next && next < retry ? next : retry,
        error: error instanceof Error ? error.message : "Не удалось обновить фото.",
      };
    }

    const saved = await db.from(table).update({ ...result, lease_until: null })
      .eq("id", id).eq("lease_until", lease).eq("stopped", test.stopped).select("id").maybeSingle();
    if (saved.error) throw saved.error;
    if (!saved.data) {
      const { error } = await owned();
      if (error) throw error;
    }
  }

  // Process distinct cards concurrently within the request deadline.
  const outcomes = await Promise.allSettled(candidates.map(candidate => processTest(candidate.id)));
  const ok = outcomes.every(outcome => outcome.status === "fulfilled");
  return NextResponse.json({ ok }, { status: ok ? 200 : 500 });
}
