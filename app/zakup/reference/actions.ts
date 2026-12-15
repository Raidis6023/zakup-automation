"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { readProcurementAccess } from "@/lib/procurement/access";
import {
  packagingFields, packagingProductColumns, packagingUpdated, cartonVolume, type Packaging, type PackagingProduct,
} from "@/lib/procurement/packaging";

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
  const write = createAdminClient().from("products").update(values).eq("id", id)
    .eq("is_active", true).eq("supply_origin", "own_import").not("master_code", "is", null);
  const { data, error } = await (version === null ? write.is(packagingUpdated, null) : write.eq(packagingUpdated, version))
    .select(packagingProductColumns + "," + packagingUpdated).maybeSingle();
  if (error) {
    console.error("[PROCUREMENT_PACKAGING_SAVE]", error.message);
    return { error: "Не удалось сохранить упаковку. Попробуйте ещё раз." };
  }
  if (!data) return { error: "Карточку уже изменили. Обновите страницу и откройте её снова." };
  revalidatePath("/zakup/reference");
  return { product: data as unknown as PackagingProduct };
}
