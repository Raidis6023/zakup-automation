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

  const { data, error } = await createAdminClient().rpc("delete_procurement_draft", {
    p_order_id: id, p_actor_id: access.user.id,
  });
  if (error?.code === "PGRST202" || error?.code === "42883") {
    return "Удаление черновиков ещё не настроено. Обратитесь к администратору.";
  }
  if (error) return error.code === "23503"
    ? "Удаление невозможно. С черновиком связаны другие записи."
    : "Не удалось удалить черновик. Попробуйте ещё раз.";
  revalidatePath("/zakup/order");
  return data ? "" : "Черновик уже удалён или передан в работу.";
}
