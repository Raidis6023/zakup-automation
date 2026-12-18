"use server";

import { revalidatePath } from "next/cache";
import { readProcurementAccess } from "@/lib/procurement/access";
import { createAdminClient } from "@/lib/supabase/admin";

export async function deleteDraft(id: string) {
  if (typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    return "Некорректный номер черновика.";
  }
  const access = await readProcurementAccess();
  if (!access?.canEdit) return "Недостаточно прав для удаления черновика.";

  // One conditional write keeps the items intact even if handoff wins the race.
  const { data, error } = await createAdminClient().from("ved_orders")
    .update({ workflow_status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("created_by_user_id", access.user.id)
    .eq("preparation_department", "procurement")
    .eq("workflow_status", "draft")
    .is("first_sent_to_ved_at", null)
    .select("id");
  if (error) return "Не удалось удалить черновик. Попробуйте ещё раз.";
  revalidatePath("/zakup/order");
  return data?.length ? "" : "Черновик уже удалён или передан в работу.";
}
