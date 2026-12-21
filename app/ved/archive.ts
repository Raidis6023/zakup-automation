"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidatePath } from "next/cache";

export async function archiveAccess() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return null;
  const { data, error } = await session.rpc("app_get_my_profile");
  const profile = Array.isArray(data) ? data[0] : data;
  return !error && profile?.user_id === user.id && profile.has_admin_access === true ? user.id : null;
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
