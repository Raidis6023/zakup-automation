import { workScope } from "@/lib/workspace/server";
import { NextRequest, NextResponse } from "next/server";
import { isSkuDate, krasnoyarskToday, periodDays } from "@/lib/sku-list/model";
import { readSkuPeriod, skuListUser } from "@/lib/sku-list/server";

export async function GET(request: NextRequest) {
  if (!await skuListUser()) return NextResponse.json({ error: "Требуется доступ к ПАНДЕ" }, { status: 401 });
  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  if (!isSkuDate(from) || !isSkuDate(to) || from > to || to > krasnoyarskToday() || periodDays(from, to) > 366) {
    return NextResponse.json({ error: "Выберите корректный период до 366 дней." }, { status: 400 });
  }
  const {market}=await workScope();
  const metrics=await readSkuPeriod(from, to, market);
  return NextResponse.json(metrics, { headers: { "Cache-Control": "private, no-store" } });
}
