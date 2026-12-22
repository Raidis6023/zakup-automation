"use server";

import { revalidatePath } from "next/cache";
import { requireSandboxAdmin } from "@/lib/sandbox/access";
import { features, type Stage } from "@/lib/sandbox/catalog";

export async function transition(id:string, revision:number, stage:Stage) {
  const { db, userId, senior } = await requireSandboxAdmin();
  if (!senior || !Object.values(features).some(f => f.id===id) ||
      !Number.isSafeInteger(revision) || revision<0 || !["verified","published","disabled"].includes(stage))
    return "Недостаточно прав или неизвестная версия.";
  const {error}=await db.rpc("sandbox_transition",{
    p_actor:userId,p_feature:id,p_revision:revision,p_stage:stage
  });
  revalidatePath("/admin/versions");
  if (error) return "Не удалось изменить статус. Обновите страницу и проверьте текущую версию.";
  revalidatePath("/ved/documents");
  return null;
}
