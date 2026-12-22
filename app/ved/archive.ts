"use server";

import { level } from "@/lib/workspace/policy";
import { workActor } from "@/lib/workspace/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidatePath } from "next/cache";

export async function archiveAccess() {
  const actor=await workActor();
  return actor && level(actor.scope,"orders")===2 ? actor.id : null;
}

export async function archiveFromList(id: string, number: string, status: string) {
  const userId = await archiveAccess();
  if (!userId) return "Недостаточно прав для архивации.";
  if (!/^[a-f\d-]{36}$/i.test(id) || !number?.trim()) return "Не удалось определить заказ.";
  const test = /^TEST-/.test(number);
  if (!test && !["ved_in_work", "production_confirmed", "in_transit", "arrived"].includes(status)) {
    return "Проверьте текущий статус заказа.";
  }
  const admin = createAdminClient();
  let query = admin.from("ved_orders").update({
    china_archive_reason: test ? "test" : "received_external",
    china_archived_at: new Date().toISOString(), china_archived_by: userId,
  }).eq("id", id).eq("order_number", number).eq("workflow_status", status)
    .is("china_archive_reason", null).neq("workflow_status", "draft");
  if (!test) query = query.eq("created_by_name", "Импорт внешних заказов");
  const { data, error } = await query.select("id").maybeSingle();
  if (error || data?.id !== id) return "Заказ изменился или недоступен. Обновите список.";
  revalidatePath("/orders");
  revalidatePath("/ved/orders");
  revalidatePath("/ved");
  revalidatePath("/zakup");
  return null;
}
