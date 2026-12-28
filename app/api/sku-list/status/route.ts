import { canEditSkuStatus } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { globalFlags, localStatuses, markets, type GlobalFlag, type LocalStatus } from "@/lib/sku-list/model";
import { skuListUser, readSkuCatalog } from "@/lib/sku-list/server";
import { savedStatus } from "@/lib/usage/server";

export async function POST(request: NextRequest) {
  const user = await skuListUser();
  if (!user) return NextResponse.json({ error: "Требуется доступ к ПАНДЕ" }, { status: 401 });
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== (request.headers.get("x-forwarded-host") ?? request.nextUrl.host)) {
    return NextResponse.json({ error: "Недопустимый источник запроса" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const master = typeof body?.masterCode === "string" ? body.masterCode.trim() : "";
  if (!master || master.length > 80) return NextResponse.json({ error: "Укажите ЕНОТ" }, { status: 400 });

  const scope = await workScope();
  if (!canEditSkuStatus(scope)) return NextResponse.json({error:"Недостаточно прав"},{status:403});
  const {market} = scope;
  if (market && (body?.marketplace!==market || body.flag!==undefined || !(await readSkuCatalog()).some(c=>c.marketplace===market && c.enot===master))) return NextResponse.json({error:"Недостаточно прав"},{status:403});
  const db = createAdminClient();
  let error;
  if (globalFlags.includes(body.flag as GlobalFlag) && typeof body.enabled === "boolean") {
    const result = body.enabled
      ? await db.from("sku_product_flags").upsert({ master_code: master, flag: body.flag }, { onConflict: "master_code,flag" })
      : await db.from("sku_product_flags").delete().eq("master_code", master).eq("flag", body.flag);
    error = result.error;
    savedStatus(user, "flag", "", !!error);
  } else if (localStatuses.includes(body.status as LocalStatus) && markets.some(market => market.id === body.marketplace)) {
    const result = await db.from("sku_marketplace_statuses").upsert({
      master_code: master, marketplace: body.marketplace, status: body.status,
    }, { onConflict: "master_code,marketplace" });
    error = result.error;
    savedStatus(user, "status", markets.find(m => m.id === body.marketplace)!.id, !!error);
  } else {
    return NextResponse.json({ error: "Проверьте статус и площадку" }, { status: 400 });
  }
  if (error) {
    console.error("[SKU LIST STATUS]", error);
    return NextResponse.json({ error: "Не удалось сохранить статус" }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
