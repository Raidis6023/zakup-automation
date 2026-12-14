import { NextResponse } from "next/server";
import { requireVedAccess, VedAccessError } from "@/lib/ved-calculation/server-access";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  try {
    const { admin, user } = await requireVedAccess(true);
    const body = await request.json().catch(() => null);
    const entity = body?.entity;
    const id = body?.id;
    if ((entity !== "offer_item" && entity !== "calculation") || typeof id !== "string" || !uuid.test(id)) {
      return NextResponse.json({ok:false,error:"Неверная запись реестра"},{status:400});
    }
    const {error} = await admin.from("ved_registry_hidden_rows")
      .upsert({entity,subject_id:id,hidden_by:user.id},{onConflict:"entity,subject_id",ignoreDuplicates:true});
    if (error) throw error;
    return NextResponse.json({ok:true});
  } catch (error) {
    if (error instanceof VedAccessError) return NextResponse.json({ok:false,error:error.message},{status:error.status});
    console.error("VED registry hide failed",error);
    return NextResponse.json({ok:false,error:"Не удалось убрать запись из реестра"},{status:500});
  }
}
