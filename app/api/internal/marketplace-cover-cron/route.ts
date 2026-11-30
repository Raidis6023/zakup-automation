import { NextRequest, NextResponse } from "next/server";

// Fail closed until a separately approved release. No database or provider calls.
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== "Bearer " + secret) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  return NextResponse.json({ ok: true, disabled: true, reason: "COVER_TESTS_DISABLED" },
    { headers: { "Cache-Control": "no-store" } });
}
