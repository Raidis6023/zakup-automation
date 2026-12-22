"use server";
import { level } from "@/lib/workspace/policy";
import { requireRole } from "@/lib/workspace/server";
import { recordBusiness } from "@/lib/usage/server";

import { getSupabaseServerSecretKey, getSupabaseServerUrl } from "@/lib/supabase/server-credentials";

import {
  revalidatePath,
} from "next/cache";

import {
  redirect,
} from "next/navigation";

import {
  createClient as createSupabaseAuthClient,
} from "@/lib/supabase/server";

import {
  syncVedOrderPhotos,
} from "@/lib/ved-order-photo-sync";
import { createAdminClient } from "@/lib/supabase/admin";
import { readProcurementAccess } from "@/lib/procurement/access";


// ============================================
// ПРОВЕРКА АВТОРИЗАЦИИ
// ============================================

async function requireAuthenticatedUser() {

  const supabase =
    await createSupabaseAuthClient();


  const {
    data: {
      user,
    },

    error,
  } =
    await supabase
      .auth
      .getUser();


  if (
    error ||
    !user
  ) {

    throw new Error(
      "Для выполнения этого действия необходимо войти в WorkSpace"
    );

  }


  return user;
}


// Изменять расчёты Китая может только отдел Закуп или администратор.
async function requireChinaEditor(calculation=false) {
  const access = await readProcurementAccess();
  if (!access) throw new Error("Для работы с закупом необходимо войти в WorkSpace");
  if (!(calculation ? access.canCalculate : access.canEdit)) throw new Error("Недостаточно прав для изменения закупа");
  if (!access.displayName) throw new Error("Для создания заказа заполните имя и фамилию в профиле");
  return access;
}

// ============================================
// НАСТРОЙКИ SUPABASE
// ============================================

function getSupabaseConfig() {
  return {
    supabaseUrl: getSupabaseServerUrl(),
    supabaseSecretKey: getSupabaseServerSecretKey(),
  };
}


// ============================================
// УНИВЕРСАЛЬНЫЙ RPC SUPABASE
// ============================================

async function callSupabaseRpc(
  functionName: string,
  body: Record<string, unknown> = {}
) {

  const {
    supabaseUrl,
    supabaseSecretKey,
  } =
    getSupabaseConfig();


  const response =
    await fetch(
      `${supabaseUrl}/rest/v1/rpc/${functionName}`,
      {
        method: "POST",

        headers: {
          apikey:
            supabaseSecretKey,

          Authorization:
            `Bearer ${supabaseSecretKey}`,

          "Content-Type":
            "application/json",
        },

        body:
          JSON.stringify(body),

        cache:
          "no-store",
      }
    );


  if (!response.ok) {

    const errorText =
      await response.text();


    throw new Error(
      `Ошибка Supabase: ${response.status} ${errorText}`
    );

  }


  return response.json();

}


// ============================================
// 1. РАССЧИТАТЬ ПОТРЕБНОСТЬ И ТРАНСПОРТ
// ============================================

export type ChinaCalculationSubmitState = {
  ok: boolean | null;
  message: string;
};

export async function runChinaCalculation(
  _previousState: ChinaCalculationSubmitState,
  _formData: FormData,
): Promise<ChinaCalculationSubmitState> {
  try {
    const { user } = await requireChinaEditor(true);

    // NEVER request WB here. Its Order Feed can be limited to one request
    // per three hours, so user clicks must not consume its rate-limit budget.
    // The secured cron imports verified FBW buyout statuses independently.
    const result = await callSupabaseRpc("run_china_transport_planning").catch(error => {
      if (error instanceof Error && /PGRST202|42883/.test(error.message)) {
        return callSupabaseRpc("run_china_calculation_with_transport");
      }
      throw error;
    }) as {
      calculation_run_id?: string;
    };

    const admin = createAdminClient();
    // Manual recalculations are attributed to the authenticated employee.
    // Audit metadata must not turn an otherwise successful calculation into an error.
    if (result?.calculation_run_id) {
      recordBusiness(user.id,"proc.demand","calculate",result.calculation_run_id);
      try {
        const { error: actorError } = await admin.from("china_calculation_runs")
          .update({ actor_id: user.id }).eq("id", result.calculation_run_id);
        if (actorError) console.error("[ZAKUP_CALCULATION] audit actor:", actorError.message);
      } catch (auditError) {
        console.error("[ZAKUP_CALCULATION] audit actor:", auditError);
      }
    }
    const [latestRun, latestFeed] = await Promise.all([
      result?.calculation_run_id
        ? admin.from("china_calculation_runs").select("sales_date_from,sales_date_to")
            .eq("id", result.calculation_run_id).maybeSingle()
        : Promise.resolve({ data: null }),
      admin.from("china_wb_feed_days").select("sale_day")
        .order("sale_day", { ascending: false }).limit(1).maybeSingle(),
    ]);

    const salesTo = latestRun.data?.sales_date_to
      ? String(latestRun.data.sales_date_to).split("T")[0]
      : "не установлен";
    const lastVerifiedWb = latestFeed.data?.sale_day
      ? String(latestFeed.data.sale_day).split("T")[0] : null;

    revalidatePath("/zakup");
    revalidatePath("/");
    return {
      ok: true,
      message: lastVerifiedWb
        ? `Потребность и кубатура пересчитаны по продажам до ${salesTo}. WB: Лента подтверждена по ${lastVerifiedWb}. Обновление Ленты выполняется автоматически.`
        : `Потребность и кубатура пересчитаны по последним подтверждённым данным до ${salesTo}. Лента WB ещё не загружена из-за ограничения частоты; автоматическая загрузка настроена. Предварительные заказы не подставлялись.`,
    };
  } catch (error) {
    console.error("[ZAKUP_CALCULATION] failed", error);

    const raw = error instanceof Error ? error.message : "";
    const jsonStart = raw.indexOf('{"code":');
    let details = "";
    if (jsonStart >= 0) {
      try {
        const payload = JSON.parse(raw.slice(jsonStart)) as { message?: unknown };
        if (typeof payload.message === "string") details = payload.message;
      } catch {
        // Never expose raw RPC response bodies or internal exception details.
      }
    }

    if (/Нет общего полного 28-дневного периода/.test(details)) {
      return { ok: false,
        message: "Нет полного 28-дневного периода продаж для всех трёх маркетплейсов. Проверьте, завершилась ли ежедневная выгрузка WB." };
    }

    if (/Закуп заблокирован:/.test(details)) {
      return { ok: false, message: details };
    }

    if (/Лента|WB:|WB Order Feed|Закуп:/.test(raw)) {
      return { ok: false, message: raw.slice(0, 350) };
    }

    if (/Недостаточно прав|необходимо войти|необходимо войти в WorkSpace|Не удалось проверить права/.test(raw)) {
      return { ok: false,
        message: "Недостаточно прав для расчёта или необходимо повторно войти в WorkSpace." };
    }

    return {
      ok: false,
      message: "Не удалось рассчитать потребность. Повторите попытку после обновления источников данных.",
    };
  }
}


// ============================================
// 2. РУЧНАЯ КОРРЕКТИРОВКА SKU
// ============================================


export async function saveChinaManualAdjustment(
  formData: FormData
) {

  const actor = await requireChinaEditor();


  const calculationItemId =
    String(
      formData.get(
        "calculationItemId"
      ) ?? ""
    );


  const scenario =
    String(
      formData.get(
        "scenario"
      ) ?? ""
    );


  const rawQuantity =
    String(
      formData.get(
        "manualQuantity"
      ) ?? ""
    );


  const comment =
    String(
      formData.get(
        "comment"
      ) ?? ""
    ).trim();


  const quantity =
    Number(
      rawQuantity
    );


  if (!calculationItemId) {

    throw new Error(
      "Не найден ID строки расчёта SKU"
    );

  }


  if (
    scenario !== "container" &&
    scenario !== "truck"
  ) {

    throw new Error(
      "Некорректный сценарий транспортировки"
    );

  }


  if (
    !Number.isInteger(
      quantity
    ) ||
    quantity < 0
  ) {

    throw new Error(
      "Количество должно быть целым числом от 0"
    );

  }


  const dashboard = await callSupabaseRpc("get_china_dashboard") as {
    simulation?: { new_products_volume_m3?: number | string } | null;
    items?: Array<{
      calculation_item_id: string;
      needs_china_order?: boolean;
      container_order_units?: number | null;
      truck_order_units?: number | null;
      units_per_carton?: number | null;
    }>;
  };

  const row = dashboard.items?.find(item =>
    item.calculation_item_id === calculationItemId
  );
  const requiredUnits = scenario === "container"
    ? Number(row?.container_order_units ?? 0)
    : Number(row?.truck_order_units ?? 0);
  if (!row || row.needs_china_order !== true || requiredUnits <= 0) {
    throw new Error("Для выбранного транспорта у артикула нет актуальной потребности в закупке");
  }

  const unitsPerCarton = Number(row.units_per_carton ?? 0);
  if (!Number.isSafeInteger(unitsPerCarton) || unitsPerCarton <= 0) {
    throw new Error("Для товара не установлена вложимость транспортной коробки");
  }
  if (quantity > 0 && (quantity < unitsPerCarton || quantity % unitsPerCarton !== 0)) {
    throw new Error("Количество должно быть кратно " + unitsPerCarton + " шт. в коробке");
  }

  await callSupabaseRpc(
    "save_china_manual_adjustment",
    {
      p_calculation_item_id:
        calculationItemId,

      p_scenario:
        scenario,

      p_manual_quantity:
        quantity,

      p_comment:
        comment || null,

      p_adjusted_by:
        actor.displayName,
    }
  );


  // Any manual SKU decision updates the exact transport volume automatically.
  // New products are not estimated by an unrelated free-text m³ input.


  await callSupabaseRpc(
    "simulate_china_transport",
    {
      p_new_products_volume_m3: 0,
    }
  );


  revalidatePath(
    "/zakup"
  );

  revalidatePath(
    "/"
  );

}


// ============================================
// 4. СФОРМИРОВАТЬ ЧЕРНОВИК ЗАКАЗА ВЭД
// ============================================

export async function createVedOrderDraft(
  formData: FormData
) {

  const actor = await requireChinaEditor();


  const scenario =
    String(
      formData.get(
        "scenario"
      ) ?? ""
    ).trim();


  // New items have no separate manual volume input in procurement.
  const newProductsVolume = 0;

  if (
    scenario !== "container" &&
    scenario !== "truck"
  ) {

    throw new Error(
      "Нельзя сформировать заказ: транспортный сценарий не определён"
    );

  }


  // ==========================================
  // СОЗДАЁМ ЗАКАЗ
  // ==========================================

  const result =
    await callSupabaseRpc(
      "create_ved_order_draft",
      {
        p_scenario:
          scenario,

        p_preparation_department:
          "procurement",

        p_created_by_name:
          actor.displayName,

        p_created_by_user_id:
          actor.user.id,

        p_new_products_volume_m3:
          newProductsVolume,
      }
    ) as {
      ok?: boolean;
      order_id?: string;
      workflow_status?: string;
      items_created?: number;
    };


  if (
    !result?.ok ||
    !result?.order_id
  ) {

    throw new Error(
      "Supabase не вернул ID созданного заказа"
    );

  }


  // У пустого черновика нет фотографий для импорта.
  // Не выполняем лишнюю загрузку из Ozon.
  if (Number(result.items_created ?? 0) > 0) {
    // ==========================================
    // АВТОМАТИЧЕСКИ ПОЛУЧАЕМ ФОТО
    // ==========================================

    try {

      const photoSyncResult =
        await syncVedOrderPhotos(
          result.order_id
        );


      console.log(
        "VED automatic photo sync completed:",
        photoSyncResult
      );

    } catch (
      error
    ) {

      console.error(
        "VED order created, but automatic photo sync failed:",
        error
      );

    }


  }

  // ==========================================
  // ОБНОВЛЯЕМ СТРАНИЦЫ
  // ==========================================

  revalidatePath(
    "/zakup"
  );

  revalidatePath(
    "/ved/orders"
  );

  revalidatePath(
    `/ved/orders/${result.order_id}`
  );


  // ==========================================
  // ОТКРЫВАЕМ ЗАКАЗ ИЗ РАЗДЕЛА "ЗАКУП"
  // ==========================================

  redirect(
    `/zakup/order/${result.order_id}`
  );

}


// ============================================
// 4A. ПОВТОРНАЯ ЗАГРУЗКА ФОТО OZON В ЧЕРНОВИК ВЭД
// ============================================

export async function refreshVedOrderPhotos(orderId: string) {
  if(level((await requireRole("ved")).scope,"orders")!==2) throw Error("Недостаточно прав");

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      orderId
    )
  ) {
    throw new Error("Некорректный ID заказа ВЭД");
  }

  const result = await syncVedOrderPhotos(orderId);

  revalidatePath(`/ved/orders/${orderId}`);
  revalidatePath("/ved/orders");

  return result;
}


// ============================================
// 5. СОЗДАТЬ PREVIEW ИМПОРТА ОСТАТКОВ
// ============================================

type StockImportRowInput = {

  source_row_number:
    number;

  warehouse_name:
    string | null;

  product_name:
    string | null;

  offer_id_raw:
    string | null;

  free_stock:
    number | null;

  barcode:
    string | null;

  parse_error:
    string | null;

};


export async function createStockImportPreview(
  input: {
    fileName: string;
    reportDate: string;
    rows: StockImportRowInput[];
  }
) {

  if(level((await requireRole("analyst")).scope,"purchase")!==3) throw Error("Недостаточно прав");


  if (!input.fileName) {

    throw new Error(
      "Не указано имя файла"
    );

  }


  if (!input.reportDate) {

    throw new Error(
      "Не определена дата отчёта"
    );

  }


  if (
    !input.rows ||
    input.rows.length === 0
  ) {

    throw new Error(
      "В Excel не найдено товаров"
    );

  }


  const result =
    await callSupabaseRpc(
      "create_stock_import_preview",
      {
        p_source_file_name:
          input.fileName,

        p_report_date:
          input.reportDate,

        p_rows:
          input.rows,
      }
    );


  if (
    typeof result !== "string" ||
    !result
  ) {

    throw new Error(
      "Supabase не вернул ID импорта"
    );

  }


  revalidatePath(
    "/stock-import"
  );


  return result;

}


// ============================================
// 6. ПОЛУЧИТЬ PREVIEW ИМПОРТА
// ============================================

export async function getStockImportPreview(
  batchId: string
) {

  if(level((await requireRole("analyst")).scope,"purchase")!==3) throw Error("Недостаточно прав");


  if (!batchId) {

    throw new Error(
      "Не указан ID импорта"
    );

  }


  return callSupabaseRpc(
    "get_stock_import_preview",
    {
      p_batch_id:
        batchId,
    }
  );

}


// ============================================
// 7. ПОДТВЕРДИТЬ ИМПОРТ
// ============================================

export async function confirmStockImport(
  batchId: string
) {

  if(level((await requireRole("analyst")).scope,"purchase")!==3) throw Error("Недостаточно прав");


  if (!batchId) {

    throw new Error(
      "Не указан ID импорта"
    );

  }


  const result =
    await callSupabaseRpc(
      "confirm_own_stock_import",
      {
        p_batch_id:
          batchId,
      }
    );


  revalidatePath(
    "/stock-import"
  );
  revalidatePath("/stocks");
  revalidatePath("/ozon");

  revalidatePath(
    "/zakup"
  );

  revalidatePath(
    "/"
  );


  let chinaRecalculation: { ok: boolean; error?: string } = { ok: false };
  try {
    // Ручные корректировки принадлежат конкретному запуску.
    // Новый расчёт не должен незаметно их сбрасывать.
    const dashboard = await callSupabaseRpc("get_china_dashboard");
    if (Array.isArray(dashboard?.items) && dashboard.items.some(
      (item: { container_manual_quantity?: number | null; truck_manual_quantity?: number | null }) =>
        item.container_manual_quantity != null || item.truck_manual_quantity != null
    )) {
      throw new Error("В последнем расчёте Китая есть ручные корректировки. Автоматический пересчёт пропущен.");
    }
    await callSupabaseRpc("run_china_calculation");
    chinaRecalculation = { ok: true };
  } catch (cause) {
    chinaRecalculation = { ok: false, error: cause instanceof Error ? cause.message : "Не удалось пересчитать Китай" };
  }
  revalidatePath("/zakup");
  revalidatePath("/stocks");
  return { ...result, chinaRecalculation };

}

export async function createChinaTransportDraft(input: {
  runId: string | null;
  vehicleId: string;
  requestId: string;
  items: { calculationItemId: string; cartons: number }[];
}): Promise<{ orderId?: string; error?: string }> {
  try {
    const actor = await requireChinaEditor();
    const isUuid = (id: string) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
    if (!isUuid(input.requestId) || !["container","truck_90","truck_100"].includes(input.vehicleId) ||
      !Array.isArray(input.items) || input.items.length > 500 ||
      input.items.some(row => !isUuid(row.calculationItemId) || !Number.isInteger(row.cartons) ||
        row.cartons <= 0 || row.cartons > 100000) ||
      new Set(input.items.map(row => row.calculationItemId)).size !== input.items.length) {
      return { error: "Проверьте транспорт и количество коробов" };
    }
    const admin = createAdminClient();
    const rows = new Map<string, string>();
    if (input.items.length) {
      if (!input.runId || !isUuid(input.runId)) return { error: "Откройте свежий расчёт потребности" };
      const { data, error } = await admin.from("china_calculation_items").select("id,product_id")
        .eq("calculation_run_id", input.runId).in("id", input.items.map(row => row.calculationItemId));
      if (error || data?.length !== input.items.length) return { error: "Состав заказа устарел. Обновите расчёт" };
      const archived = await admin.from("products").select("id")
        .not("enot_archive_code","is",null).in("id",data.map(row => row.product_id)).limit(1);
      if (archived.error || archived.data?.length) return { error: "Проверьте архив ЕНОТ и обновите состав заказа" };
      for (const row of data) rows.set(row.id, row.product_id);
    }
    const { data, error } = await admin.rpc("create_china_transport_draft", {
      p_run_id: input.runId, p_vehicle: input.vehicleId, p_request_id: input.requestId,
      p_actor_id: actor.user.id, p_actor_name: actor.displayName,
      p_items: input.items.map(item => ({
        mode: "catalog", product_id: rows.get(item.calculationItemId), cartons: item.cartons,
      })),
    });
    if (error || typeof data !== "string" || !isUuid(data)) {
      console.error("[ZAKUP_DRAFT]", error?.message);
      return { error: input.items.length
        ? "Не удалось создать черновик. Проверьте актуальность расчёта"
        : "Не удалось создать черновик. Повторите попытку." };
    }
    revalidatePath("/zakup");
    revalidatePath("/zakup/order");
    revalidatePath("/ved/orders");
    recordBusiness(actor.user.id,"proc.draft","create",data,input.runId?"calculation":"manual");
    return { orderId: data };
  } catch (error) {
    console.error("[ZAKUP_DRAFT]", error);
    return { error: "Не удалось оформить заказ. Проверьте права на раздел «Закуп»" };
  }
}
