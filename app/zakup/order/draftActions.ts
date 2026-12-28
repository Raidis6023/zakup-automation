"use server";

import { revalidatePath } from "next/cache";
import { readProcurementAccess } from "@/lib/procurement/access";
import { createAdminClient } from "@/lib/supabase/admin";

export async function renameDraft(id: string, previous: string | null, value: string) {
  const access = await readProcurementAccess();
  if (!access?.canEdit) return "Недостаточно прав для переименования.";
  if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      typeof value !== "string" || value.length>100 || /[\p{Cc}]/u.test(value) ||
      (previous!==null && (typeof previous!=="string" || previous.length>100))) return "Проверьте название черновика.";
  const title = value.trim() || null;
  if (title===previous) return "";
  const query = createAdminClient().from("ved_orders")
    .update({ draft_title:title, updated_at:new Date().toISOString() })
    .eq("id",id).eq("created_by_user_id",access.user.id).is("china_archive_reason",null)
    .not("draft_number","is",null)
    .or("and(preparation_department.eq.procurement,workflow_status.eq.draft),and(preparation_department.in.(procurement,analytics),workflow_status.eq.returned_for_edit)");
  const { data,error } = await (previous===null ? query.is("draft_title",null) : query.eq("draft_title",previous))
    .select("id").maybeSingle();
  if (error) return "Не удалось изменить название.";
  if (!data) return "Черновик изменён или уже передан в ВЭД. Обновите список.";
  revalidatePath("/zakup/order");
  revalidatePath("/zakup/order/"+id);
  revalidatePath("/ved/orders");
  return "";
}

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
