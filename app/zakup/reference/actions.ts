"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { readProcurementAccess } from "@/lib/procurement/access";
import { archivedCodes } from "@/lib/enot-archive";
import {
  packagingFields, cartonVolume, type Packaging, type PackagingProduct,
} from "@/lib/procurement/packaging";

export async function setProcurementSource(code: string, source: string, id: string | null, version: string | null) {
  const access = await readProcurementAccess();
  if (!access?.canEdit) return "Менять источник снабжения может только аналитик.";
  const uuid = (val: unknown) => typeof val === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(val);
  if (typeof code !== "string" || !code.trim() || code.length > 64 ||
      !["china", "russia", "partner", "kit", "stopped", "unknown"].includes(source) ||
      (version !== null && !uuid(version)) || (source === "china" && !uuid(id))) {
    return "Проверьте ЕНОТ, источник и выбранный товар.";
  }
  const db = createAdminClient();
  if ((await archivedCodes(db)).has(code)) return "ЕНОТ перенесён в архив.";
  const { data, error } = await db.rpc("proc_set_source", {
    p_code: code, p_source: source, p_id: source === "china" ? id : null,
    p_version: version, p_actor: access.user.id,
  });
  if (error) return "Не удалось изменить источник снабжения.";
  if (data !== true) return "Карточка изменилась. Обновите страницу и проверьте источник.";
  revalidatePath("/sku-list");
  revalidatePath("/zakup/reference");
  revalidatePath("/zakup");
  return "";
}

function readPackaging(form: FormData): Packaging {
  const entries = packagingFields.map(field => {
    const input = form.get(field);
    if (typeof input !== "string") throw new Error("Проверьте данные короба.");
    const text = input.trim().replace(",", ".");
    if (!text) return [field, null] as const;
    if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error("В параметрах короба укажите положительные числа.");
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) throw new Error("В параметрах короба укажите положительные числа.");
    if (field === "units_per_carton" && (!Number.isInteger(value) || value > 2147483647)) {
      throw new Error("Вложимость должна быть целым числом.");
    }
    if (field.endsWith("_mm")) {
      const millimetres = Math.round(value * 10);
      if (millimetres > 2147483647 || Math.abs(millimetres / 10 - value) > 1e-8) {
        throw new Error("Укажите габариты с точностью до одного миллиметра.");
      }
      return [field, millimetres] as const;
    }
    return [field, value] as const;
  });
  const values = Object.fromEntries(entries) as Packaging;
  values.transport_carton_volume_m3 = cartonVolume(
    values.carton_length_mm, values.carton_width_mm, values.carton_height_mm,
  ) ?? values.transport_carton_volume_m3;
  return values;
}

export async function saveProcurementPackaging(id: string, version: string | null, form: FormData) {
  if (typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
    (version !== null && (typeof version !== "string" || !Number.isFinite(Date.parse(version))))) {
    return { error: "Некорректная карточка товара." };
  }
  const access = await readProcurementAccess();
  if (!access?.canEdit) return { error: "Недостаточно прав для изменения упаковки." };
  let values: Packaging;
  try {
    values = readPackaging(form);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Проверьте данные короба." };
  }
  const {data,error}=await createAdminClient().rpc("proc_save_packaging",{
    p_id:id,p_version:version,p_actor:access.user.id,p_author:access.displayName||"Аналитик",p_values:values
  });
  if (error) {
    console.error("[PROCUREMENT_PACKAGING_SAVE]", error.message);
    return { error: "Не удалось сохранить упаковку. Попробуйте ещё раз." };
  }
  if (!data) return { error: "Карточку уже изменили. Обновите страницу и откройте её снова." };
  revalidatePath("/zakup");
  revalidatePath("/zakup/reference");
  return { product: data as unknown as PackagingProduct };
}

export async function packagingHistory(id:string){
 const access=await readProcurementAccess();
 if(!access?.canEdit)throw Error("Недостаточно прав");
 const {data,error}=await createAdminClient().from("proc_packaging_history").select("id,author,changed_at,previous,current_values").eq("product_id",id).order("changed_at",{ascending:false}).limit(100);
 if(error)throw Error("История недоступна");
 return data??[];
}
