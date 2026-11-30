import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
function disabled() {
  return NextResponse.json({ ok: false, code: "COVER_TESTS_DISABLED", error: "А/Б-тестирование временно отключено до согласования и функциональной приёмки." },
    { status: 503, headers: { "Cache-Control": "no-store" } });
}
// No uploads, schedule changes, database calls or marketplace requests.
export async function GET() { return disabled(); }
export async function POST() { return disabled(); }
