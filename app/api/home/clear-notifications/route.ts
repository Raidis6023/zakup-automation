import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  const session = await createClient();
  const {data, error} = await session.auth.getClaims();
  const user = data?.claims?.sub;
  if (error || !user) return NextResponse.json({ok: false}, {status: 401});
  const body = await request.json().catch(() => null);
  if (body?.user !== user || typeof body?.latest !== "string" || !/^[a-f0-9-]{36}$/i.test(body.latest)) {
    return NextResponse.json({ok: false}, {status: 400});
  }
  const admin = createAdminClient();
  // Use the user's newest displayed row as a cutoff, including older pages
  // but leaving notifications that arrived after the snapshot untouched.
  const {data: latest, error: lookupError} = await admin.from("app_notifications")
    .select("created_at").eq("recipient_id", user).eq("id", body.latest).maybeSingle();
  if (lookupError || !latest) return NextResponse.json({ok: false}, {status: 409});
  const result = await admin.from("app_notifications").update({dismissed_at: new Date().toISOString()})
    .eq("recipient_id", user).is("dismissed_at", null).lte("created_at", latest.created_at);
  return NextResponse.json({ok: !result.error}, {status: result.error ? 503 : 200});
}
