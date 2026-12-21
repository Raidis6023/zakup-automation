"use client";

import { displayNumber, exactSurplus } from "@/lib/number-display";
import { useConfirmAction } from "@/app/ui/ConfirmAction";
import { track } from "@/lib/usage/client";


import Button from "./ui/Button";
import VedOrderAddItemsDialog from "./VedOrderAddItemsDialog";
import VedOrderPreparationBlocks from "./VedOrderPreparationBlocks";
import { cargoWeight, payloadKg, vehicles } from "@/lib/procurement/china-plan";
import "./ved-order-detail.css";

import {
  useEffect,
  useState,
  Fragment,
  type ReactNode,
} from "react";


// ============================================================
// TYPES: ORDER
// ============================================================

type VedOrder = {
  id: string;

  order_number: string | null;

  status: string;
  workflow_status: string;

  created_by_name: string | null;

  preparation_department: string | null;
  preparation_responsible_name: string | null;

  ved_responsible_user_id: string | null;
  ved_responsible_name: string | null;

  calculation_scenario: string | null;
  transport_mode: string | null;
  transport_variant: string | null;
  china_plan_vehicle?: string | null;

  transport_units: number | null;
  selected_capacity_m3: number | null;
  new_products_volume_m3: number;

  first_sent_to_ved_at: string | null;
  last_sent_to_ved_at: string | null;

  ved_taken_at: string | null;

  production_handoff_date: string | null;
  production_confirmed_at: string | null;

  expected_arrival_date: string | null;
  actual_arrival_date: string | null;

  created_at: string;
  updated_at: string;
};


type VedOrderItem = {
  id: string;
  product_id: string | null;

  status: string;
  item_kind: string;
  added_manually: boolean;

  chinese_article_snapshot: string | null;
  our_article_snapshot: string | null;
  product_name_snapshot: string | null;

  photo_url: string | null;
  characteristics_confirmed_at: string | null;
  order_terms_confirmed_at: string | null;
  import_hs_code: string | null;
  import_carton_length_cm: number | null;
  import_carton_width_cm: number | null;
  import_carton_height_cm: number | null;
  import_individual_length_cm: number | null;
  import_individual_width_cm: number | null;
  import_individual_height_cm: number | null;

  priority_group: string | null;
  position_sort: number | null;

  demand_container_units: number | null;
  demand_truck_units: number | null;
  selected_demand_units: number | null;

  moq_quantity: number | null;
  moq_confirmed_at: string | null;

  unit_price_cny: number | null;
  price_confirmed_at: string | null;

  moq_excess_review_required: boolean;
  moq_review_status: string;

  units_per_carton_snapshot: number | null;
  carton_volume_m3_snapshot: number | null;
  carton_weight_kg_snapshot: number | null;

  cartons: number | null;
  order_quantity: number;

  coverage_after_order_days: number | null;

  is_partial_fill: boolean;
  manual_cartons_override: boolean;

  incoterm: string | null;
  port: string | null;

  analytics_comment: string | null;
  ved_comment: string | null;

  total_price_cny: number | null;
  total_volume_m3: number | null;
  total_weight_tons: number | null;

  quantity: number;
};


type VedOrderTotals = {
  items_count: number;

  total_units: number;
  total_cartons: number;

  total_price_cny: number;
  total_volume_m3: number;
  total_weight_tons: number;
};


type VedOrderStatistics = {
  items_count: number;
  characteristics_confirmed: number;
  order_block_confirmed: number;

  terms_confirmed: number;
  terms_pending: number;

  moq_review_pending: number;

  ready_for_transport: number;

  missing_chinese_article: number;
  missing_weight: number;
};


type VedOrderResponse = {
  ok: boolean;
  error?: string;

  order?: VedOrder;

  totals?: VedOrderTotals;
  statistics?: VedOrderStatistics;

  items?: VedOrderItem[];
};


// ============================================================
// PREPARATION TYPES
// ============================================================

type TermsPreview = {
  ok: boolean;
  error?: string;

  item_id?: string;

  selected_demand_units?: number;

  standard_cartons?: number;
  standard_quantity?: number;

  final_cartons?: number;
  final_quantity?: number;

  coverage_after_order_days?: number | null;

  target_coverage_days?: number;

  moq_review_required?: boolean;

  total_price_cny?: number;
  total_volume_m3?: number | null;
  total_weight_tons?: number | null;
};


type PreparationResponse = {
  ok: boolean;
  error?: string;

  item_id?: string;

  chinese_article?: string | null;
  carton_weight_kg?: number | null;
};


// ============================================================
// VED TYPES
// ============================================================

type VedEditResponse = {
  ok: boolean;
  error?: string;

  item_id?: string;
  order_id?: string;

  our_article?: string | null;

  unit_price_cny?: number;
  units_per_carton?: number;

  carton_volume_m3?: number;
  carton_weight_kg?: number;

  order_quantity?: number;

  incoterm?: string;

  port?: string | null;
  ved_comment?: string | null;
};


type VedMoqResponse = {
  ok: boolean;
  error?: string;

  item_id?: string;
  order_id?: string;

  moq_quantity?: number;

  cartons?: number;
  order_quantity?: number;

  coverage_after_order_days?: number | null;

  moq_review_required?: boolean;
  moq_review_status?: string;

  total_price_cny?: number | null;
  total_volume_m3?: number | null;
  total_weight_tons?: number | null;
};


// ============================================================
// HANDOFF TYPES
// ============================================================

type HandoffProblemItem = {
  item_id?: string;

  our_article?: string | null;
  product_name?: string | null;

  problems?: string[];
};


type HandoffReadiness = {
  ok: boolean;
  error?: string;

  order_id?: string;
  workflow_status?: string;

  ready?: boolean;

  total_items?: number;
  included_items?: number;
  excluded_items?: number;

  problem_items?: HandoffProblemItem[];
};


type HandoffSendResponse = {
  ok: boolean;
  error?: string;

  sent?: boolean;

  order_id?: string;
  workflow_status?: string;

  readiness?: HandoffReadiness;
};

const orderPageSize = 8;
const orderStages = [
  { label: "Подготовка", statuses: ["draft", "returned_for_edit"] },
  { label: "ВЭД", statuses: ["sent_to_ved", "ved_in_work"] },
  { label: "Производство", statuses: ["production_confirmed"] },
  { label: "В пути", statuses: ["in_transit"] },
  { label: "Прибыл", statuses: ["arrived"] },
];


// ============================================================
// PREPARATION EDITORS
// ============================================================

type ItemEditorState = {
  chineseArticle: string;

  cartonWeightKg: string;

  moq: string;
  price: string;
  manualCartons: string;

  loadingPreparation: boolean;
  loadingPreview: boolean;
  loadingConfirm: boolean;
  loadingReview: boolean;

  error: string;

  preview: TermsPreview | null;
};


type EditorsState = {
  [itemId: string]:
    ItemEditorState;
};


// ============================================================
// VED EDITORS
// ============================================================

type VedEditorState = {
  ourArticle: string;

  unitPriceCny: string;

  unitsPerCarton: string;

  cartonVolumeM3: string;
  cartonWeightKg: string;

  moqQuantity: string;

  incoterm: string;

  port: string;

  vedComment: string;

  loading: boolean;
  loadingMoq: boolean;

  error: string;
};


type VedEditorsState = {
  [itemId: string]:
    VedEditorState;
};


// ============================================================
// HELPERS
// ============================================================

function formatNumber(value: number | null | undefined, digits = 0) {
  return displayNumber(value, digits);
}


function formatDate(
  value:
    string
    | null
    | undefined
) {

  if (!value) {

    return "—";

  }


  const date =
    new Date(value);


  if (
    Number.isNaN(
      date.getTime()
    )
  ) {

    return value;

  }


  return date
    .toLocaleDateString(
      "ru-RU"
    );

}


function parsePositiveNumber(
  value:
    string
):
  number | null {

  const normalized =
    value
      .trim()
      .replace(
        /\s/g,
        ""
      )
      .replace(
        ",",
        "."
      );


  if (!normalized) {

    return null;

  }


  const parsed =
    Number(
      normalized
    );


  if (
    !Number.isFinite(
      parsed
    )
    ||
    parsed <= 0
  ) {

    return null;

  }


  return parsed;

}


function parsePositiveInteger(
  value:
    string
):
  number | null {

  const parsed =
    parsePositiveNumber(
      value
    );


  if (
    parsed === null
    ||
    !Number.isInteger(
      parsed
    )
  ) {

    return null;

  }


  return parsed;

}


function getWorkflowLabel(
  status:
    string
) {

  switch (status) {

    case "draft":
      return "Черновик";

    case "sent_to_ved":
      return "Передан в ВЭД";

    case "ved_in_work":
      return "В работе ВЭД";

    case "returned_for_edit":
      return "Возвращён на редактирование";

    case "production_confirmed":
      return "Передан в производство";

    case "in_transit":
      return "В пути";

    case "arrived":
      return "Прибыл";

    case "rejected":
      return "Отклонён";

    case "cancelled":
      return "Отменён";

    default:
      return status;

  }

}


function getTermsStatus(
  item:
    VedOrderItem
) {

  if (
    item.moq_review_status ===
    "rejected"
  ) {

    return "Не заказывать";

  }


  if (
    !item.moq_confirmed_at
    ||
    !item.price_confirmed_at
  ) {

    return "Требует подтверждения";

  }


  if (
    item.moq_review_status ===
    "pending"
  ) {

    return "Решение по MOQ";

  }


  if (
    item.order_quantity > 0
  ) {

    return "Готов к заказу";

  }


  return "Условия подтверждены";

}


function getItemListStatus(
  item:
    VedOrderItem
) {

  if (
    item.moq_review_status ===
    "rejected"
  ) {

    return "Не заказывать";

  }


  if (
    item.moq_review_status ===
    "pending"
  ) {

    return "Решение по MOQ";

  }


  if (
    !item.moq_confirmed_at
    ||
    !item.price_confirmed_at
    ||
    !item.chinese_article_snapshot
    ||
    !item.carton_weight_kg_snapshot
    ||
    !item.photo_url
  ) {

    return "Нужно заполнить";

  }


  if (
    item.order_quantity > 0
  ) {

    return "Готов";

  }


  return "Подготовка";

}


// ============================================================
// SMALL UI
// ============================================================

function CompactMetric(
  {
    label,
    value,
  }:
  {
    label: string;
    value: string;
  }
) {

  return (

    <div
      style={{
        minWidth:
          "110px",

        padding:
          "10px 12px",

        border:
          "1px solid var(--border)",

        borderRadius:
          "10px",

        background:
          "var(--card)",
      }}
    >

      <div
        className="muted"

        style={{
          fontSize:
            "11px",

          marginBottom:
            "4px",
        }}
      >
        {label}
      </div>


      <div
        style={{
          fontSize:
            "17px",

          lineHeight:
            1.15,

          fontWeight:
            700,
        }}
      >
        {value}
      </div>

    </div>

  );

}


function ReadOnlyField(
  {
    label,
    value,
  }:
  {
    label: string;
    value: string;
  }
) {

  return (

    <div>

      <div
        className="card-label"

        style={{
          marginBottom:
            "6px",
        }}
      >
        {label}
      </div>


      <div
        style={{
          minHeight:
            "40px",

          display:
            "flex",

          alignItems:
            "center",

          padding:
            "0 11px",

          border:
            "1px solid var(--border)",

          borderRadius:
            "8px",
        }}
      >
        {value}
      </div>

    </div>

  );

}


function ProductPhoto(
  {
    url,
    article,
    size = 64,
  }:
  {
    url: string | null;
    article: string | null;
    size?: number;
  }
) {

  const photoUrl =
    url?.trim();


  if (!photoUrl) {

    return (

      <div
        style={{
          width:
            `${size}px`,

          height:
            `${size}px`,

          border:
            "1px solid var(--border)",

          borderRadius:
            "10px",

          display:
            "flex",

          alignItems:
            "center",

          justifyContent:
            "center",

          textAlign:
            "center",

          padding:
            "6px",

          fontSize:
            "11px",

          opacity:
            0.6,
        }}
      >
        Нет фото
      </div>

    );

  }


  return (

    <a
      href={
        photoUrl
      }

      target="_blank"

      rel="noreferrer"

      aria-label={
        article
          ? `Открыть фото ${article}`
          : "Открыть фото"
      }

      onClick={
        (
          event
        ) => {

          event.stopPropagation();

        }
      }

      style={{
        display:
          "block",

        width:
          `${size}px`,

        height:
          `${size}px`,

        flexShrink:
          0,

        border:
          "1px solid var(--border)",

        borderRadius:
          "10px",

        overflow:
          "hidden",

        background:
          "var(--card)",
      }}
    >

      <div
        style={{
          width:
            "100%",

          height:
            "100%",

          backgroundImage:
            `url("${photoUrl}")`,

          backgroundSize:
            "contain",

          backgroundPosition:
            "center",

          backgroundRepeat:
            "no-repeat",
        }}
      />

    </a>

  );

}


// ============================================================
// COMPONENT
// ============================================================

export default function VedOrderDetailClient(
  {
    orderId,
    excelExportUrl,
    excelExportAvailable,
    workflowActions,
  }:
  {
    orderId: string;
    excelExportUrl?: string;
    excelExportAvailable?: boolean;
    workflowActions?: ReactNode;
  }
) {
  const ask = useConfirmAction();

  const [
    data,
    setData,
  ] =
    useState<VedOrderResponse | null>(
      null
    );


  const [
    loading,
    setLoading,
  ] =
    useState(
      true
    );

  const [removingItemId, setRemovingItemId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [transportError, setTransportError] = useState("");
  const [changingTransport, setChangingTransport] = useState(false);

  async function changeChinaVehicle(vehicle: string) {
    setChangingTransport(true);
    setTransportError("");
    try {
      const response = await fetch("/api/ved-orders/" + encodeURIComponent(orderId) + "/add-items", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vehicle }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Не удалось изменить транспорт");
      await refreshAll();
    } catch (issue) {
      setTransportError(issue instanceof Error ? issue.message : "Не удалось изменить транспорт");
    } finally {
      setChangingTransport(false);
    }
  }
  const [uploadingPhotoId, setUploadingPhotoId] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState("");


  const [
    error,
    setError,
  ] =
    useState(
      ""
    );


  const [
    editors,
    setEditors,
  ] =
    useState<EditorsState>(
      {}
    );


  const [
    vedEditors,
    setVedEditors,
  ] =
    useState<VedEditorsState>(
      {}
    );


  const [
    selectedItemId,
    setSelectedItemId,
  ] =
    useState<string | null>(
      null
    );


  const [
    handoff,
    setHandoff,
  ] =
    useState<HandoffReadiness | null>(
      null
    );


  const [
    loadingHandoff,
    setLoadingHandoff,
  ] =
    useState(
      false
    );


  const [
    sendingHandoff,
    setSendingHandoff,
  ] =
    useState(
      false
    );


  const [
    handoffError,
    setHandoffError,
  ] =
    useState(
      ""
    );


  const [
    handoffMessage,
    setHandoffMessage,
  ] =
    useState(
      ""
    );


  const [itemQuery, setItemQuery] = useState("");
  const [itemFilter, setItemFilter] = useState("all");
  const [itemPage, setItemPage] = useState(1);


  const [
    vedSaveMessage,
    setVedSaveMessage,
  ] =
    useState(
      ""
    );


  // ==========================================================
  // LOAD ORDER
  // ==========================================================

  async function loadOrder(
    showPageLoader =
      false
  ) {

    if (
      showPageLoader
    ) {

      setLoading(
        true
      );

    }


    setError(
      ""
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/${orderId}`,
          {
            method:
              "GET",

            cache:
              "no-store",
          }
        );


      const result:
        VedOrderResponse =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось получить заказ"
        );

      }


      setData(
        result
      );


      const loadedItems =
        result.items
        ??
        [];


      const nextEditors:
        EditorsState =
          {};


      const nextVedEditors:
        VedEditorsState =
          {};


      for (
        const item
        of loadedItems
      ) {

        nextEditors[
          item.id
        ] = {

          chineseArticle:
            item
              .chinese_article_snapshot
            ??
            "",

          cartonWeightKg:
            item
              .carton_weight_kg_snapshot
            === null

              ? ""

              : String(
                  item
                    .carton_weight_kg_snapshot
                ),

          moq:
            item
              .moq_quantity
            === null

              ? ""

              : String(
                  item
                    .moq_quantity
                ),

          price:
            item
              .unit_price_cny
            === null

              ? ""

              : String(
                  item
                    .unit_price_cny
                ),

          manualCartons: item.cartons === null ? "0" : String(item.cartons),

          loadingPreparation:
            false,

          loadingPreview:
            false,

          loadingConfirm:
            false,

          loadingReview:
            false,

          error:
            "",

          preview:
            null,
        };


        nextVedEditors[
          item.id
        ] = {

          ourArticle:
            item
              .our_article_snapshot
            ??
            "",

          unitPriceCny:
            item
              .unit_price_cny
            === null

              ? ""

              : String(
                  item
                    .unit_price_cny
                ),

          unitsPerCarton:
            item
              .units_per_carton_snapshot
            === null

              ? ""

              : String(
                  item
                    .units_per_carton_snapshot
                ),

          cartonVolumeM3:
            item
              .carton_volume_m3_snapshot
            === null

              ? ""

              : String(
                  item
                    .carton_volume_m3_snapshot
                ),

          cartonWeightKg:
            item
              .carton_weight_kg_snapshot
            === null

              ? ""

              : String(
                  item
                    .carton_weight_kg_snapshot
                ),

          moqQuantity:
            item
              .moq_quantity
            === null

              ? ""

              : String(
                  item
                    .moq_quantity
                ),

          // New/manual goods must never acquire FOB/FCA without a choice.
          incoterm: item.incoterm ?? "",

          port:
            item.port
            ??
            "",

          vedComment:
            item.ved_comment
            ??
            "",

          loading:
            false,

          loadingMoq:
            false,

          error:
            "",
        };

      }


      setEditors(
        nextEditors
      );


      setVedEditors(
        nextVedEditors
      );


      setSelectedItemId(
        (
          current
        ) => {

          if (
            current
            &&
            loadedItems.some(
              (
                item
              ) =>
                item.id ===
                current
            )
          ) {

            return current;

          }


          return null;

        }
      );


    } catch (
      caughtError
    ) {

      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Неизвестная ошибка"
      );

    } finally {

      if (
        showPageLoader
      ) {

        setLoading(
          false
        );

      }

    }

  }


  // ==========================================================
  // HANDOFF READINESS
  // ==========================================================

  async function loadHandoffReadiness() {

    setLoadingHandoff(
      true
    );

    setHandoffError(
      ""
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/${orderId}/handoff`,
          {
            method:
              "GET",

            cache:
              "no-store",
          }
        );


      const result:
        HandoffReadiness =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось проверить готовность заказа"
        );

      }


      setHandoff(
        result
      );


    } catch (
      caughtError
    ) {

      setHandoffError(
        caughtError instanceof Error
          ? caughtError.message
          : "Неизвестная ошибка проверки готовности"
      );
      setHandoff(null);

    } finally {

      setLoadingHandoff(
        false
      );

    }

  }


  // ==========================================================
  // INITIAL LOAD
  // ==========================================================

  useEffect(
    () => {

      void loadOrder(
        true
      );

      void loadHandoffReadiness();

      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [
      orderId,
    ]
  );


  async function refreshAll() {

    await Promise.all(
      [
        loadOrder(
          false
        ),

        loadHandoffReadiness(),
      ]
    );

  }

  async function removeManualItem(itemId: string) {
    if (removingItemId || !await ask("Удалить товар", "Удалить добавленный товар из черновика заказа?")) {
      return;
    }
    setRemoveError("");
    setRemovingItemId(itemId);
    try {
      const response = await fetch(
        "/api/ved-orders/" + encodeURIComponent(orderId) + "/add-items", {
          method: "DELETE",
          cache: "no-store",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemId }),
        }
      );
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) {
        throw new Error(result.error || "Не удалось удалить товар");
      }
      setSelectedItemId(current => current === itemId ? null : current);
      await refreshAll();
    } catch (cause) {
      setRemoveError(cause instanceof Error ? cause.message : "Ошибка удаления позиции");
    } finally {
      setRemovingItemId(null);
    }
  }




  async function uploadManualPhoto(itemId: string, file: File) {
    if (uploadingPhotoId) return;
    setPhotoUploadError("");
    if (file.size > 3 * 1024 * 1024) {
      setPhotoUploadError("Фото не должно превышать 3 МБ");
      return;
    }
    setUploadingPhotoId(itemId);
    try {
      const data = new FormData();
      data.append("photo", file);
      const response = await fetch(
        "/api/ved-orders/" + encodeURIComponent(orderId) +
        "/excel-photo/" + encodeURIComponent(itemId), {
          method: "POST", cache: "no-store",
          credentials: "same-origin", body: data
        }
      );
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error || "Фото не сохранено");
      await refreshAll();
    } catch (cause) {
      setPhotoUploadError(cause instanceof Error ? cause.message : "Ошибка загрузки фото");
    } finally {
      setUploadingPhotoId(null);
    }
  }

  // ==========================================================
  // UPDATE PREPARATION EDITOR
  // ==========================================================

  function updateEditor(
    itemId:
      string,

    patch:
      Partial<ItemEditorState>
  ) {

    setEditors(
      (
        current
      ) => ({

        ...current,

        [itemId]: {

          ...(current[
            itemId
          ] ?? {

            chineseArticle:
              "",

            cartonWeightKg:
              "",

            moq:
              "",

            price:
              "",

            manualCartons: "0",

            loadingPreparation:
              false,

            loadingPreview:
              false,

            loadingConfirm:
              false,

            loadingReview:
              false,

            error:
              "",

            preview:
              null,

          }),

          ...patch,

        },

      })
    );

  }


  // ==========================================================
  // UPDATE VED EDITOR
  // ==========================================================

  function updateVedEditor(
    itemId:
      string,

    patch:
      Partial<VedEditorState>
  ) {

    setVedEditors(
      (
        current
      ) => ({

        ...current,

        [itemId]: {

          ...(current[
            itemId
          ] ?? {

            ourArticle:
              "",

            unitPriceCny:
              "",

            unitsPerCarton:
              "",

            cartonVolumeM3:
              "",

            cartonWeightKg:
              "",

            moqQuantity:
              "",

            incoterm:
              "",

            port:
              "",

            vedComment:
              "",

            loading:
              false,

            loadingMoq:
              false,

            error:
              "",

          }),

          ...patch,

        },

      })
    );

  }


  function getPreparationActor() {

    const actorName =
      data
        ?.order
        ?.preparation_responsible_name
        ?.trim();


    const actorRole =
      data
        ?.order
        ?.preparation_department ===
        "procurement"

        ? "procurement"

        : "analytics";


    return {
      actorName,
      actorRole,
    };

  }


  // ==========================================================
  // SAVE PREPARATION
  // ==========================================================

  async function savePreparationData(
    item:
      VedOrderItem
  ) {

    const editor =
      editors[
        item.id
      ];


    if (!editor) {

      return;

    }


    const chineseArticle =
      editor
        .chineseArticle
        .trim();


    if (!chineseArticle) {

      updateEditor(
        item.id,
        {
          error:
            "Укажите китайский артикул",
        }
      );

      return;

    }


    const cartonWeightKg =
      parsePositiveNumber(
        editor
          .cartonWeightKg
      );


    if (
      cartonWeightKg ===
      null
    ) {

      updateEditor(
        item.id,
        {
          error:
            "Укажите вес транспортного короба",
        }
      );

      return;

    }


    const {
      actorName,
      actorRole,
    } =
      getPreparationActor();


    if (!actorName) {

      updateEditor(
        item.id,
        {
          error:
            "У заказа не указан ответственный сотрудник",
        }
      );

      return;

    }


    updateEditor(
      item.id,
      {
        loadingPreparation:
          true,

        error:
          "",
      }
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/items/${item.id}/preparation`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  chineseArticle,

                  cartonWeightKg,

                  actorName,

                  actorUserId:
                    null,

                  actorRole,
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        PreparationResponse =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось сохранить данные позиции"
        );

      }


      await refreshAll();


    } catch (
      caughtError
    ) {

      updateEditor(
        item.id,
        {
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Неизвестная ошибка сохранения",
        }
      );

    } finally {

      updateEditor(
        item.id,
        {
          loadingPreparation:
            false,
        }
      );

    }

  }


  // ==========================================================
  // PREVIEW TERMS
  // ==========================================================

  async function previewTerms(
    item:
      VedOrderItem
  ) {

    const editor =
      editors[
        item.id
      ];


    if (!editor) {

      return;

    }


    const moq =
      parsePositiveNumber(
        editor.moq
      );


    const price =
      parsePositiveNumber(
        editor.price
      );


    if (
      moq === null
      ||
      !Number.isInteger(
        moq
      )
    ) {

      updateEditor(
        item.id,
        {
          error:
            "MOQ должен быть целым числом больше 0",
        }
      );

      return;

    }


    if (
      price === null
    ) {

      updateEditor(
        item.id,
        {
          error:
            "Укажите цену за единицу в юанях",
        }
      );

      return;

    }



    // Manually added products have no demand calculated by procurement.
    // 0 cartons confirms MOQ/price without automatically ordering the MOQ.
    const manualCartons = item.added_manually && item.selected_demand_units === null
      ? Number(editor.manualCartons) : undefined;
    if (manualCartons !== undefined && (
      editor.manualCartons.trim() === "" ||
      !Number.isSafeInteger(manualCartons) || manualCartons < 0 || manualCartons > 100000
    )) {
      updateEditor(item.id, {
        error: "Укажите целое количество коробов от 0 до 100 000",
        preview: null,
      });
      return;
    }

    updateEditor(
      item.id,
      {
        loadingPreview:
          true,

        error:
          "",

        preview:
          null,
      }
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/items/${item.id}/terms`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  action:
                    "preview",

                  moqQuantity:
                    moq,

                  unitPriceCny:
                    price,

                  ...(manualCartons !== undefined ? { manualCartons } : {}),
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        TermsPreview =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось выполнить расчёт"
        );

      }


      updateEditor(
        item.id,
        {
          preview:
            result,

          error:
            "",
        }
      );


    } catch (
      caughtError
    ) {

      updateEditor(
        item.id,
        {
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Неизвестная ошибка расчёта",
        }
      );

    } finally {

      updateEditor(
        item.id,
        {
          loadingPreview:
            false,
        }
      );

    }

  }


  // ==========================================================
  // CONFIRM TERMS
  // ==========================================================

  async function confirmTerms(
    item:
      VedOrderItem
  ) {

    const editor =
      editors[
        item.id
      ];


    if (!editor) {

      return;

    }


    const moq =
      parsePositiveNumber(
        editor.moq
      );


    const price =
      parsePositiveNumber(
        editor.price
      );


    if (
      moq === null
      ||
      !Number.isInteger(
        moq
      )
    ) {

      updateEditor(
        item.id,
        {
          error:
            "MOQ должен быть целым числом больше 0",
        }
      );

      return;

    }


    if (
      price === null
    ) {

      updateEditor(
        item.id,
        {
          error:
            "Укажите цену за единицу в юанях",
        }
      );

      return;

    }


    const {
      actorName,
      actorRole,
    } =
      getPreparationActor();


    if (!actorName) {

      updateEditor(
        item.id,
        {
          error:
            "У заказа не указан ответственный сотрудник",
        }
      );

      return;

    }



    // Manually added products have no demand calculated by procurement.
    // 0 cartons confirms MOQ/price without automatically ordering the MOQ.
    const manualCartons = item.added_manually && item.selected_demand_units === null
      ? Number(editor.manualCartons) : undefined;
    if (manualCartons !== undefined && (
      editor.manualCartons.trim() === "" ||
      !Number.isSafeInteger(manualCartons) || manualCartons < 0 || manualCartons > 100000
    )) {
      updateEditor(item.id, {
        error: "Укажите целое количество коробов от 0 до 100 000",
        preview: null,
      });
      return;
    }

    updateEditor(
      item.id,
      {
        loadingConfirm:
          true,

        error:
          "",
      }
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/items/${item.id}/terms`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  action:
                    "confirm",

                  moqQuantity:
                    moq,

                  unitPriceCny:
                    price,

                  ...(manualCartons !== undefined ? { manualCartons } : {}),

                  actorName,

                  actorUserId:
                    null,

                  actorRole,
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        TermsPreview =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось подтвердить MOQ и цену"
        );

      }


      await refreshAll();


    } catch (
      caughtError
    ) {

      updateEditor(
        item.id,
        {
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Неизвестная ошибка подтверждения",
        }
      );

    } finally {

      updateEditor(
        item.id,
        {
          loadingConfirm:
            false,
        }
      );

    }

  }


  // ==========================================================
  // MOQ REVIEW
  // ==========================================================

  async function resolveMoqReview(
    item:
      VedOrderItem,

    decision:
      "approve"
      |
      "reject"
  ) {

    const {
      actorName,
      actorRole,
    } =
      getPreparationActor();


    if (!actorName) {

      updateEditor(
        item.id,
        {
          error:
            "У заказа не указан ответственный сотрудник",
        }
      );

      return;

    }


    updateEditor(
      item.id,
      {
        loadingReview:
          true,

        error:
          "",
      }
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/items/${item.id}/moq-review`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  decision,

                  actorName,

                  actorUserId:
                    null,

                  actorRole,

                  comment:
                    null,
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        TermsPreview =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось сохранить решение по MOQ"
        );

      }


      await refreshAll();


    } catch (
      caughtError
    ) {

      updateEditor(
        item.id,
        {
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Неизвестная ошибка решения по MOQ",
        }
      );

    } finally {

      updateEditor(
        item.id,
        {
          loadingReview:
            false,
        }
      );

    }

  }


  // ==========================================================
  // SAVE VED DATA
  // ==========================================================

  async function saveVedItem(
    item:
      VedOrderItem
  ) {

    const editor =
      vedEditors[
        item.id
      ];


    if (!editor) {

      return;

    }


    const actorName =
      data
        ?.order
        ?.ved_responsible_name
        ?.trim();


    if (!actorName) {

      updateVedEditor(
        item.id,
        {
          error:
            "У заказа не назначен ответственный ВЭД",
        }
      );

      return;

    }


    const unitPriceCny =
      parsePositiveNumber(
        editor.unitPriceCny
      );


    if (
      unitPriceCny ===
      null
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "Укажите цену за 1 шт.",
        }
      );

      return;

    }


    const unitsPerCarton =
      parsePositiveInteger(
        editor.unitsPerCarton
      );


    if (
      unitsPerCarton ===
      null
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "Вложимость должна быть целым числом больше 0",
        }
      );

      return;

    }


    const cartonVolumeM3 =
      parsePositiveNumber(
        editor.cartonVolumeM3
      );


    if (
      cartonVolumeM3 ===
      null
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "Укажите объём транспортного короба",
        }
      );

      return;

    }


    const cartonWeightKg =
      parsePositiveNumber(
        editor.cartonWeightKg
      );


    if (
      cartonWeightKg ===
      null
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "Укажите вес транспортного короба",
        }
      );

      return;

    }


    const incoterm =
      editor
        .incoterm
        .trim()
        .toUpperCase();


    if (
      incoterm !==
        "FOB"
      &&
      incoterm !==
        "FCA"
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "Условия поставки должны быть FOB или FCA",
        }
      );

      return;

    }


    setVedSaveMessage(
      ""
    );


    updateVedEditor(
      item.id,
      {
        loading:
          true,

        error:
          "",
      }
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/items/${item.id}/ved-edit`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  ourArticle:
                    editor
                      .ourArticle
                      .trim()
                    ||
                    null,

                  unitPriceCny,

                  unitsPerCarton,

                  cartonVolumeM3,

                  cartonWeightKg,

                  incoterm,

                  port:
                    editor
                      .port
                      .trim()
                    ||
                    null,

                  vedComment:
                    editor
                      .vedComment
                      .trim()
                    ||
                    null,

                  actorName,

                  actorUserId:
                    data
                      ?.order
                      ?.ved_responsible_user_id
                    ??
                    null,

                  actorRole:
                    "ved",
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        VedEditResponse =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось сохранить изменения ВЭД"
        );

      }


      await refreshAll();


      setVedSaveMessage(
        "Изменения ВЭД сохранены"
      );


    } catch (
      caughtError
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Неизвестная ошибка сохранения ВЭД",
        }
      );

    } finally {

      updateVedEditor(
        item.id,
        {
          loading:
            false,
        }
      );

    }

  }


  // ==========================================================
  // SAVE VED MOQ
  // ==========================================================

  async function saveVedMoq(
    item:
      VedOrderItem
  ) {

    const editor =
      vedEditors[
        item.id
      ];


    if (!editor) {

      return;

    }


    if (
      data
        ?.order
        ?.workflow_status !==
        "ved_in_work"
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "MOQ можно менять только до передачи заказа в производство",
        }
      );

      return;

    }


    const actorName =
      data
        ?.order
        ?.ved_responsible_name
        ?.trim();


    if (!actorName) {

      updateVedEditor(
        item.id,
        {
          error:
            "У заказа не назначен ответственный ВЭД",
        }
      );

      return;

    }


    const moqQuantity =
      parsePositiveInteger(
        editor.moqQuantity
      );


    if (
      moqQuantity ===
      null
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            "MOQ должен быть целым числом больше 0",
        }
      );

      return;

    }


    setVedSaveMessage(
      ""
    );


    updateVedEditor(
      item.id,
      {
        loadingMoq:
          true,

        error:
          "",
      }
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/items/${item.id}/ved-moq`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  moqQuantity,

                  actorName,

                  actorUserId:
                    data
                      ?.order
                      ?.ved_responsible_user_id
                    ??
                    null,

                  actorRole:
                    "ved",
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        VedMoqResponse =
          await response.json();


      if (
        !response.ok
        ||
        !result.ok
      ) {

        throw new Error(
          result.error
          ||
          "Не удалось изменить MOQ"
        );

      }


      await refreshAll();


      setVedSaveMessage(
        `MOQ изменён на ${formatNumber(
          result.moq_quantity
        )}. Количество заказа пересчитано.`
      );


    } catch (
      caughtError
    ) {

      updateVedEditor(
        item.id,
        {
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Неизвестная ошибка изменения MOQ",
        }
      );

    } finally {

      updateVedEditor(
        item.id,
        {
          loadingMoq:
            false,
        }
      );

    }

  }


  // ==========================================================
  // SEND TO VED
  // ==========================================================

  async function sendToVed() {

    if (
      !handoff
      ||
      !handoff.ready
    ) {

      setHandoffError(
        "Заказ пока не готов к передаче в ВЭД"
      );

      return;

    }


    const {
      actorName,
      actorRole,
    } =
      getPreparationActor();


    if (!actorName) {

      setHandoffError(
        "У заказа не указан ответственный сотрудник"
      );

      return;

    }


    setSendingHandoff(
      true
    );

    setHandoffError(
      ""
    );

    setHandoffMessage(
      ""
    );


    try {

      const response =
        await fetch(
          `/api/ved-orders/${orderId}/handoff`,
          {
            method:
              "POST",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify(
                {
                  actorName,

                  actorUserId:
                    null,

                  actorRole,
                }
              ),

            cache:
              "no-store",
          }
        );


      const result:
        HandoffSendResponse =
          await response.json();


      if (!response.ok) {

        throw new Error(
          result.error
          ||
          "Не удалось передать заказ в ВЭД"
        );

      }


      if (
        !result.ok
        ||
        !result.sent
      ) {

        if (
          result.readiness
        ) {

          setHandoff(
            result.readiness
          );

        }


        throw new Error(
          result.error
          ||
          "Заказ не готов к передаче в ВЭД"
        );

      }


      setHandoffMessage(
        "Заказ успешно передан в ВЭД"
      );


      await refreshAll();


    } catch (
      caughtError
    ) {

      track("proc.handoff","submit","error",{entry:"manual",reason:caughtError instanceof TypeError?"network":"validation"});
      setHandoffError(
        caughtError instanceof Error
          ? caughtError.message
          : "Неизвестная ошибка передачи заказа"
      );

    } finally {

      setSendingHandoff(
        false
      );

    }

  }


  // ==========================================================
  // LOADING
  // ==========================================================

  if (
    loading
  ) {

    return (

      <section className="section">

        <div className="muted">
          Загружаем заказ...
        </div>

      </section>

    );

  }


  if (
    error
    ||
    !data
    ||
    !data.order
  ) {

    return (

      <section className="section">

        <h2 className="section-title">
          Не удалось открыть заказ
        </h2>


        <div className="reason-box">

          <div className="reason-text">
            {error || "Заказ не найден"}
          </div>

        </div>

      </section>

    );

  }


  const order =
    data.order;


  const totals =
    data.totals;


  const items =
    data.items
    ??
    [];

  const problemsByItem = new Map<string, string[]>();
  const issueCounts = new Map<string, number>();
  for (const { item_id, problems = [] } of handoff?.problem_items ?? []) {
    if (!item_id) continue;
    problemsByItem.set(item_id, problems);
    for (const problem of new Set(problems)) {
      issueCounts.set(problem, (issueCounts.get(problem) ?? 0) + 1);
    }
  }
  const commonIssues = [...issueCounts].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const eligibleItems = items.filter(item => item.moq_review_status !== "rejected");
  const readyCount = handoff ? eligibleItems.filter(item => !problemsByItem.has(item.id)).length : null;
  const query = itemQuery.trim().toLocaleLowerCase("ru");
  const activeIssue = itemFilter.startsWith("issue:") ? itemFilter.slice(6) : null;
  const filteredItems = items.filter(item => {
    const problems = problemsByItem.get(item.id);
    if (itemFilter === "problems" && !problems) return false;
    if (itemFilter === "ready" && (!handoff || problems || item.moq_review_status === "rejected")) return false;
    if (activeIssue && !problems?.includes(activeIssue)) return false;
    return !query || [item.product_name_snapshot, item.our_article_snapshot, item.chinese_article_snapshot]
      .some(value => value?.toLocaleLowerCase("ru").includes(query));
  });
  const pageCount = Math.max(1, Math.ceil(filteredItems.length / orderPageSize));
  const currentPage = Math.min(itemPage, pageCount);
  const pageOffset = (currentPage - 1) * orderPageSize;
  const pageItems = filteredItems.slice(pageOffset, pageOffset + orderPageSize);

  const selectedItem =
    pageItems.find(
      (
        item
      ) =>
        item.id ===
        selectedItemId
    )
    ??
    null;


  const selectedEditor =
    selectedItem
      ? editors[
          selectedItem.id
        ]
      : null;


  const selectedVedEditor =
    selectedItem
      ? vedEditors[
          selectedItem.id
        ]
      : null;


  const selectedPreview =
    selectedEditor
      ?.preview
    ??
    null;


  const selectedBusy =
    Boolean(
      selectedEditor
        ?.loadingPreparation
      ||
      selectedEditor
        ?.loadingPreview
      ||
      selectedEditor
        ?.loadingConfirm
      ||
      selectedEditor
        ?.loadingReview
    );


  const selectedVedBusy =
    Boolean(
      selectedVedEditor
        ?.loading
      ||
      selectedVedEditor
        ?.loadingMoq
    );


  const chineseArticleLocked =
    Boolean(
      selectedItem
        ?.chinese_article_snapshot
    );


  const targetDays =
    order.calculation_scenario ===
      "container"

      ? (order.china_plan_vehicle ? 90 : 100)

      : (order.china_plan_vehicle ? 80 : 70);


  const preparationEditable =
    order.workflow_status ===
      "draft"
    ||
    order.workflow_status ===
      "returned_for_edit";


  const vedWaiting =
    order.workflow_status ===
      "sent_to_ved";


  const vedEditable =
    order.workflow_status ===
      "ved_in_work"
    ||
    order.workflow_status ===
      "production_confirmed"
    ||
    order.workflow_status ===
      "in_transit";


  const vedMoqEditable =
    order.workflow_status ===
      "ved_in_work";


  const chinaVehicle = vehicles.find(vehicle => vehicle.id === order.china_plan_vehicle);
  const shipmentItems = items.filter(item => item.status !== "cancelled" && item.status !== "rejected" && item.order_quantity > 0);
  const unknownVolume = shipmentItems.filter(item => !(Number(item.carton_volume_m3_snapshot) > 0) || !(Number(item.cartons) > 0));
  const chinaVolume = shipmentItems.reduce((sum, item) =>
    sum + Number(item.carton_volume_m3_snapshot ?? 0) * Number(item.cartons ?? 0), 0);
  const payload = cargoWeight(shipmentItems.map(item => ({
    cartons: Number(item.cartons) || -1, kg: Number(item.carton_weight_kg_snapshot),
  })));
  const chinaLoadReady = !payload.missing && !payload.overweight && (!chinaVehicle || (!unknownVolume.length &&
    chinaVolume >= chinaVehicle.capacity - 10 - 1e-8 && chinaVolume <= chinaVehicle.capacity + 1e-8));

  const pricePartial = shipmentItems.some(item => !(Number(item.unit_price_cny) > 0));
  const weightPartial = shipmentItems.some(item => !(Number(item.carton_weight_kg_snapshot) > 0));
  const stageIndex = orderStages.findIndex(stage => stage.statuses.includes(order.workflow_status));
  const dates = [
    { label: "Передан в ВЭД", value: order.first_sent_to_ved_at },
    { label: "Взял в работу ВЭД", value: order.ved_taken_at },
    { label: "В производство", value: order.production_handoff_date },
    { label: "Ожидаемое прибытие", value: order.expected_arrival_date },
    { label: "Фактическое прибытие", value: order.actual_arrival_date },
  ].filter(date => date.value);

  function filterItems(value: string) {
    setItemFilter(value);
    setItemPage(1);
    setSelectedItemId(null);
  }

  function changeItemPage(page: number) {
    setItemPage(page);
    setSelectedItemId(null);
  }

  function toggleItem(itemId: string) {
    setSelectedItemId(current => current === itemId ? null : itemId);
    setVedSaveMessage("");
  }

  // Original item editor with MOQ, price, calculations and VED controls.
  // Mount only once, inside the currently expanded table row.
  const expandedItemDetail = selectedItem ? (
<section
          id="ved-order-item-detail"

          style={{
            padding: "14px 18px",
            margin: 0,
            background: "transparent",
          }}
        >

          <div
            style={{
              display:
                "flex",

              gap:
                "16px",

              alignItems:
                "flex-start",
            }}
          >

            <div className="ved-excel-detail-photo">
              <ProductPhoto
                url={selectedItem.photo_url}
                article={selectedItem.our_article_snapshot}
                size={120}
              />
              {["draft", "returned_for_edit"].includes(order.workflow_status) && (
                <label className="ved-excel-photo-upload">
                  {uploadingPhotoId === selectedItem.id ? "Загружаем фото…" :
                    selectedItem.photo_url ? "Заменить фото" : "Добавить фото"}
                  <input type="file" accept="image/jpeg,image/png,image/webp"
                    disabled={uploadingPhotoId !== null}
                    onChange={event => {
                      const file = event.target.files?.[0];
                      if (file) void uploadManualPhoto(selectedItem.id, file);
                      event.target.value = "";
                    }}
                  />
                </label>
              )}
              {photoUploadError && <span role="alert" className="ved-excel-error">
                {photoUploadError}
              </span>}
            </div>


            <div
              style={{
                minWidth:
                  0,

                flex:
                  1,
              }}
            >

              <div className="small-label">
                КАРТОЧКА ТОВАРА
              </div>


              <h2
                style={{
                  margin:
                    "5px 0",

                  fontSize:
                    "22px",
                }}
              >
                {selectedItem
                  .our_article_snapshot
                  ??
                  "Без артикула"}
              </h2>


              <div
                style={{
                  fontWeight:
                    600,

                  lineHeight:
                    1.35,

                  maxWidth:
                    "800px",
                }}
              >
                {selectedItem
                  .product_name_snapshot
                  ??
                  "Наименование не указано"}
              </div>


              <div
                className="muted"

                style={{
                  marginTop:
                    "8px",
                }}
              >
                Статус:{" "}

                <strong>
                  {getTermsStatus(
                    selectedItem
                  )}
                </strong>
              </div>

            </div>

          </div>


          {/* Two independently confirmed blocks: the only procurement approvals. */}
          {preparationEditable && (
            <VedOrderPreparationBlocks
              key={selectedItem.id + ":" +
                (selectedItem.characteristics_confirmed_at || "") + ":" +
                (selectedItem.order_terms_confirmed_at || "") + ":" +
                String(selectedItem.units_per_carton_snapshot ?? "")}
              item={selectedItem}
              onSaved={refreshAll}
            />
          )}

          {/* ==================================================
              WAITING FOR VED
              ================================================== */}

          {vedWaiting && (

            <div
              className="reason-box"

              style={{
                marginTop:
                  "22px",
              }}
            >

              <strong>
                Заказ передан в ВЭД
              </strong>


              <div className="reason-text">
                Редактирование позиции станет доступно после того,
                как сотрудник ВЭД нажмёт «Взять в работу».
              </div>

            </div>

          )}


          {/* ==================================================
              VED MODE
              ================================================== */}

          {vedEditable
            &&
            selectedVedEditor && (

            <div
              style={{
                marginTop:
                  "22px",

                paddingTop:
                  "18px",

                borderTop:
                  "1px solid var(--border)",
              }}
            >

              <div
                style={{
                  display:
                    "flex",

                  justifyContent:
                    "space-between",

                  gap:
                    "12px",

                  alignItems:
                    "center",

                  flexWrap:
                    "wrap",

                  marginBottom:
                    "14px",
                }}
              >

                <div>

                  <div
                    style={{
                      fontWeight:
                        700,

                      fontSize:
                        "17px",
                    }}
                  >
                    Работа ВЭД
                  </div>


                  <div
                    className="muted"

                    style={{
                      marginTop:
                        "3px",
                    }}
                  >
                    Ответственный:{" "}

                    {order
                      .ved_responsible_name
                      ??
                      "—"}
                  </div>

                </div>


                <div
                  style={{
                    padding:
                      "5px 9px",

                    border:
                      "1px solid var(--border)",

                    borderRadius:
                      "999px",

                    fontSize:
                      "12px",

                    fontWeight:
                      700,
                  }}
                >
                  {getWorkflowLabel(
                    order.workflow_status
                  )}
                </div>

              </div>


              <div
                style={{
                  display:
                    "grid",

                  gridTemplateColumns:
                    "repeat(auto-fit, minmax(220px, 1fr))",

                  gap:
                    "14px",
                }}
              >

                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    Наш артикул
                  </div>


                  <input
                    type="text"

                    value={
                      selectedVedEditor
                        .ourArticle
                    }

                    disabled={
                      selectedVedBusy
                      ||
                      (
                        selectedItem.item_kind ===
                          "existing"
                        &&
                        Boolean(
                          selectedItem
                            .our_article_snapshot
                        )
                      )
                    }

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            ourArticle:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    className="ws-editor-input"
                  />

                </div>


                <ReadOnlyField
                  label="Китайский артикул"
                  value={
                    selectedItem
                      .chinese_article_snapshot
                    ??
                    "—"
                  }
                />


                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    Цена за 1 шт., CNY
                  </div>


                  <input
                    type="text"

                    inputMode="decimal"

                    value={
                      selectedVedEditor
                        .unitPriceCny
                    }

                    disabled={
                      selectedVedBusy
                    }

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            unitPriceCny:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    className="ws-editor-input"
                  />

                </div>


                {/* =================================================
                    MOQ
                    ================================================= */}

                {vedMoqEditable ? (

                  <div>

                    <div
                      className="card-label"

                      style={{
                        marginBottom:
                          "6px",
                      }}
                    >
                      MOQ
                    </div>


                    <input
                      type="text"

                      inputMode="numeric"

                      value={
                        selectedVedEditor
                          .moqQuantity
                      }

                      disabled={
                        selectedVedBusy
                      }

                      onChange={
                        (
                          event
                        ) => {

                          updateVedEditor(
                            selectedItem.id,
                            {
                              moqQuantity:
                                event
                                  .target
                                  .value,

                              error:
                                "",
                            }
                          );

                        }
                      }

                      className="ws-editor-input"
                    />

                  </div>

                ) : (

                  <ReadOnlyField
                    label="MOQ"
                    value={
                      formatNumber(
                        selectedItem
                          .moq_quantity
                      )
                    }
                  />

                )}


                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    В 1 коробе, шт.
                  </div>


                  <input
                    type="text"

                    inputMode="numeric"

                    value={
                      selectedVedEditor
                        .unitsPerCarton
                    }

                    disabled={
                      selectedVedBusy
                    }

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            unitsPerCarton:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    className="ws-editor-input"
                  />

                </div>


                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    Объём 1 короба, м³
                  </div>


                  <input
                    type="text"

                    inputMode="decimal"

                    value={
                      selectedVedEditor
                        .cartonVolumeM3
                    }

                    disabled={
                      selectedVedBusy
                    }

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            cartonVolumeM3:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    className="ws-editor-input"
                  />

                </div>


                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    Вес 1 короба, кг
                  </div>


                  <input
                    type="text"

                    inputMode="decimal"

                    value={
                      selectedVedEditor
                        .cartonWeightKg
                    }

                    disabled={
                      selectedVedBusy
                    }

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            cartonWeightKg:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    className="ws-editor-input"
                  />

                </div>


                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    Условия поставки
                  </div>


                  <select
                    value={
                      selectedVedEditor
                        .incoterm
                    }

                    disabled={
                      selectedVedBusy
                    }

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            incoterm:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    style={{
                      width:
                        "100%",

                      minHeight:
                        "40px",

                      padding:
                        "0 11px",

                      border:
                        "1px solid var(--border)",

                      borderRadius:
                        "8px",

                      background:
                        "var(--background)",

                      color:
                        "var(--text)",
                    }}
                  >

                    <option value="">Выберите условия поставки</option>

                    <option value="FOB">
                      FOB
                    </option>

                    <option value="FCA">
                      FCA
                    </option>

                  </select>

                </div>


                <div>

                  <div
                    className="card-label"

                    style={{
                      marginBottom:
                        "6px",
                    }}
                  >
                    Порт
                  </div>


                  <input
                    type="text"

                    value={
                      selectedVedEditor.port
                    }

                    disabled={
                      selectedVedBusy
                    }

                    placeholder=
                      "Укажите порт"

                    onChange={
                      (
                        event
                      ) => {

                        updateVedEditor(
                          selectedItem.id,
                          {
                            port:
                              event
                                .target
                                .value,

                            error:
                              "",
                          }
                        );

                      }
                    }

                    className="ws-editor-input"
                  />

                </div>

              </div>


              {/* ==================================================
                  VED ACTIONS
                  ================================================== */}

              <div
                style={{
                  display:
                    "flex",

                  gap:
                    "9px",

                  flexWrap:
                    "wrap",

                  alignItems:
                    "center",

                  marginTop:
                    "14px",
                }}
              >

                <Button
                  type="button"

                  

                  disabled={
                    selectedVedBusy
                  }

                  onClick={
                    () => {

                      void saveVedItem(
                        selectedItem
                      );

                    }
                  }
                >

                  {selectedVedEditor.loading

                    ? "Сохраняем..."

                    : "Сохранить изменения ВЭД"}

                </Button>


                {vedMoqEditable && (

                  <Button variant="secondary"
                    type="button"

                    

                    disabled={
                      selectedVedBusy
                    }

                    onClick={
                      () => {

                        void saveVedMoq(
                          selectedItem
                        );

                      }
                    }
                  >

                    {selectedVedEditor
                      .loadingMoq

                      ? "Пересчитываем..."

                      : "Пересчитать по новому MOQ"}

                  </Button>

                )}

              </div>


              {vedMoqEditable && (

                <div
                  className="muted"

                  style={{
                    marginTop:
                      "8px",

                    fontSize:
                      "12px",
                  }}
                >
                  Если вы изменили цену или данные упаковки,
                  сначала нажмите «Сохранить изменения ВЭД»,
                  а затем меняйте MOQ.
                </div>

              )}


              {!vedMoqEditable && (

                <div
                  className="muted"

                  style={{
                    marginTop:
                      "8px",

                    fontSize:
                      "12px",
                  }}
                >
                  После передачи заказа в производство изменение MOQ заблокировано.
                </div>

              )}


              {vedSaveMessage && (

                <div
                  style={{
                    marginTop:
                      "10px",

                    fontWeight:
                      700,
                  }}
                >
                  {vedSaveMessage}
                </div>

              )}


              {selectedVedEditor.error && (

                <div
                  style={{
                    marginTop:
                      "10px",

                    color:
                      "#d64545",

                    fontWeight:
                      600,
                  }}
                >
                  {selectedVedEditor.error}
                </div>

              )}


              {/* ==================================================
                  CURRENT RESULT
                  ================================================== */}

              <div
                style={{
                  marginTop:
                    "18px",

                  paddingTop:
                    "16px",

                  borderTop:
                    "1px solid var(--border)",
                }}
              >

                <div
                  style={{
                    fontWeight:
                      700,

                    marginBottom:
                      "10px",
                  }}
                >
                  Текущий результат
                </div>


                <div
                  style={{
                    display:
                      "grid",

                    gridTemplateColumns:
                      "repeat(auto-fit, minmax(135px, 1fr))",

                    gap:
                      "8px",
                  }}
                >

                  <CompactMetric
                    label="MOQ"
                    value={
                      formatNumber(
                        selectedItem
                          .moq_quantity
                      )
                    }
                  />


                  <CompactMetric
                    label="Коробов"
                    value={
                      formatNumber(
                        selectedItem.cartons
                      )
                    }
                  />


                  <CompactMetric
                    label="К заказу"
                    value={
                      `${formatNumber(
                        selectedItem
                          .order_quantity
                      )} шт.`
                    }
                  />


                  <CompactMetric
                    label="Стоимость"
                    value={
                      selectedItem
                        .total_price_cny ===
                        null

                        ? "—"

                        : `${formatNumber(
                            selectedItem
                              .total_price_cny,
                            0
                          )} CNY`
                    }
                  />


                  <CompactMetric
                    label="Объём"
                    value={
                      `${formatNumber(
                        selectedItem
                          .total_volume_m3,
                        2
                      )} м³`
                    }
                  />


                  <CompactMetric
                    label="Вес"
                    value={
                      `${formatNumber(
                        selectedItem
                          .total_weight_tons,
                        6
                      )} т`
                    }
                  />


                  <CompactMetric
                    label="Покрытие"
                    value={
                      selectedItem
                        .coverage_after_order_days ===
                        null

                        ? "—"

                        : `${formatNumber(
                            selectedItem
                              .coverage_after_order_days,
                            1
                          )} дн.`
                    }
                  />

                </div>

              </div>


              {/* ==================================================
                  COMMENT
                  ================================================== */}

              <div
                style={{
                  marginTop:
                    "16px",
                }}
              >

                <div
                  className="card-label"

                  style={{
                    marginBottom:
                      "6px",
                  }}
                >
                  Комментарий ВЭД
                </div>


                <textarea
                  value={
                    selectedVedEditor
                      .vedComment
                  }

                  disabled={
                    selectedVedBusy
                  }

                  placeholder=
                    "Комментарий ВЭД по позиции"

                  rows={
                    4
                  }

                  onChange={
                    (
                      event
                    ) => {

                      updateVedEditor(
                        selectedItem.id,
                        {
                          vedComment:
                            event
                              .target
                              .value,

                          error:
                            "",
                        }
                      );

                    }
                  }

                  style={{
                    width:
                      "100%",

                    padding:
                      "10px 11px",

                    border:
                      "1px solid var(--border)",

                    borderRadius:
                      "8px",

                    resize:
                      "vertical",

                    background:
                      "var(--background)",

                    color:
                      "var(--text)",

                    font:
                      "inherit",
                  }}
                />

              </div>

            </div>

          )}


          {/* ==================================================
              ITEM TOTAL
              ================================================== */}

          <div
            style={{
              marginTop:
                "22px",

              paddingTop:
                "18px",

              borderTop:
                "1px solid var(--border)",
            }}
          >

            <div
              style={{
                fontWeight:
                  700,

                marginBottom:
                  "12px",
              }}
            >
              Итог позиции
            </div>


            <div
              style={{
                display:
                  "grid",

                gridTemplateColumns:
                  "repeat(auto-fit, minmax(135px, 1fr))",

                gap:
                  "8px",
              }}
            >

              <CompactMetric
                label="Коробов"
                value={
                  formatNumber(
                    selectedItem.cartons
                  )
                }
              />


              <CompactMetric
                label="К заказу"
                value={
                  `${formatNumber(
                    selectedItem
                      .order_quantity
                  )} шт.`
                }
              />


              <CompactMetric
                label="Стоимость"
                value={
                  selectedItem
                    .total_price_cny ===
                    null

                    ? "—"

                    : `${formatNumber(
                        selectedItem
                          .total_price_cny,
                        0
                      )} CNY`
                }
              />


              <CompactMetric
                label="Объём"
                value={
                  `${formatNumber(
                    selectedItem
                      .total_volume_m3,
                    2
                  )} м³`
                }
              />


              <CompactMetric
                label="Вес"
                value={
                  `${formatNumber(
                    selectedItem
                      .total_weight_tons,
                    6
                  )} т`
                }
              />


              <CompactMetric
                label="Покрытие"
                value={
                  selectedItem
                    .coverage_after_order_days ===
                    null

                    ? "—"

                    : `${formatNumber(
                        selectedItem
                          .coverage_after_order_days,
                        1
                      )} дн.`
                }
              />

            </div>

          </div>


          {/* ==================================================
              ANALYTICS COMMENT
              ================================================== */}

          <div
            style={{
              marginTop:
                "18px",

              paddingTop:
                "16px",

              borderTop:
                "1px solid var(--border)",
            }}
          >

            <div className="card-label">
              Комментарий аналитики
            </div>


            <div
              style={{
                marginTop:
                  "6px",

                whiteSpace:
                  "pre-wrap",
              }}
            >
              {selectedItem
                .analytics_comment
                ??
                "—"}
            </div>

          </div>

        </section>
  ) : null;


  return (
    <div className="ved-order-layout">
      <header className="ved-order-heading">
        <div>
          <div className="ved-order-title">
            <h1>Заказ в Китай{order.order_number ? " · " + order.order_number : ""}</h1>
            <span className="ved-order-status">{getWorkflowLabel(order.workflow_status)}</span>
          </div>
          <div className="ved-order-meta">
            <span>Ответственный: <strong>{order.preparation_responsible_name ?? "—"}</strong></span>
            <span>Отдел: <strong>{order.preparation_department === "analytics" ? "Аналитика" :
              order.preparation_department === "procurement" ? "Закуп" : "—"}</strong></span>
            <time dateTime={order.created_at} aria-description="Дата создания">{formatDate(order.created_at)}</time>
            {(!preparationEditable || order.ved_responsible_name) &&
              <span>Ответственный ВЭД: <strong>{order.ved_responsible_name ?? "не назначен"}</strong></span>}
          </div>
        </div>
        <div className="ved-order-actions">
          {preparationEditable && (
            <VedOrderAddItemsDialog
              orderId={orderId}
              existingProductIds={items.flatMap(item => item.product_id ? [item.product_id] : [])}
              onAdded={refreshAll}
            />
          )}
          {excelExportAvailable && excelExportUrl && (
            <a href={excelExportUrl} className="secondary-button ved-order-export">Экспорт Excel</a>
          )}
          {preparationEditable && (
            <Button variant="secondary" disabled={!handoff?.ready || !chinaLoadReady || sendingHandoff || loadingHandoff}
              data-usage="proc.handoff" onClick={() => void sendToVed()}>
              {sendingHandoff ? "Передаём…" : "Передать в ВЭД"}
            </Button>
          )}
        </div>
      </header>

      {workflowActions}

      {totals && (
        <dl className="ved-order-totals" aria-label="Итоги заказа">
          <div><dt>Позиций</dt><dd>{formatNumber(items.length)}</dd></div>
          <div><dt>Коробов</dt><dd>{formatNumber(totals.total_cartons)}</dd></div>
          <div><dt>Единиц</dt><dd>{formatNumber(totals.total_units)}</dd></div>
          <div><dt>Стоимость</dt><dd>{formatNumber(totals.total_price_cny, 0)} CNY
            {pricePartial && <small>Частично</small>}</dd></div>
          <div><dt>Расчётный вес</dt><dd>{formatNumber(totals.total_weight_tons, 3)} т
            {weightPartial && <small>Частично</small>}</dd></div>
        </dl>
      )}

      <div className="ved-order-workarea">
        <section className="ved-order-panel ved-order-items" aria-labelledby="ved-order-items-heading">
          <div className="ved-order-table-toolbar">
            <h2 id="ved-order-items-heading">Состав заказа</h2>
            <input type="search" className="input workspace-search-field" autoComplete="off"
              aria-label="Поиск по названию или артикулу" value={itemQuery}
              onChange={event => {
                setItemQuery(event.target.value);
                changeItemPage(1);
              }} />
            <select className="input" aria-label="Фильтр позиций заказа" value={itemFilter}
              onChange={event => filterItems(event.target.value)}>
              <option value="all">Все позиции</option>
              <option value="problems" disabled={!handoff}>Нужно заполнить</option>
              <option value="ready" disabled={!handoff}>Готовы к передаче</option>
              {activeIssue && <option value={itemFilter}>{activeIssue}</option>}
            </select>
          </div>

          {removeError && <p role="alert" className="ved-add-remove-error ved-order-inline-message">{removeError}</p>}

          <div className="ved-order-table-scroll">
            <table className="ved-order-table">
              <colgroup>
                <col />
                <col className="ved-order-col-article" />
                <col className="ved-order-col-article" />
                <col className="ved-order-col-count" />
                <col className="ved-order-col-count" />
                <col className="ved-order-col-amount" />
                <col className="ved-order-col-status" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Товар</th>
                  <th scope="col">Наш артикул</th>
                  <th scope="col">Кит. артикул</th>
                  <th scope="col" className="ved-order-numeric">Коробов</th>
                  <th scope="col" className="ved-order-numeric">Шт.</th>
                  <th scope="col" className="ved-order-numeric">Сумма</th>
                  <th scope="col">Статус</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.length === 0 && <tr><td className="ved-order-empty" colSpan={7}>
                  {items.length ? "Нет позиций по выбранным условиям" : "В заказе пока нет товаров"}
                </td></tr>}
                {pageItems.map(item => {
                  const selected = selectedItem?.id === item.id;
                  const problems = problemsByItem.get(item.id);
                  const name = item.product_name_snapshot || item.our_article_snapshot || "Без названия";
                  const status = getItemListStatus(item);
                  const displayStatus = handoff && status !== "Не заказывать" && status !== "Решение по MOQ"
                    ? (problems ? "Нужно заполнить" : "Готов") : status;

                  return (
                    <Fragment key={item.id}>
                      <tr className="ved-order-item-row" data-expanded={selected}
                        onClick={() => toggleItem(item.id)}>
                        <td>
                          <div className="ved-order-item-product">
                            <ProductPhoto url={item.photo_url} article={item.our_article_snapshot} size={38} />
                            <button type="button" className="ved-order-item-toggle" aria-expanded={selected}
                              aria-controls={selected ? "ved-order-item-detail" : undefined}
                              aria-label={name} onClick={event => {
                                event.stopPropagation();
                                toggleItem(item.id);
                              }}>{name}</button>
                          </div>
                        </td>
                        <td className="ved-order-article">{item.our_article_snapshot || "—"}</td>
                        <td>{item.chinese_article_snapshot || "—"}</td>
                        <td className="ved-order-numeric">{formatNumber(item.cartons)}</td>
                        <td className="ved-order-numeric"><strong>{formatNumber(item.order_quantity)}</strong></td>
                        <td className="ved-order-numeric">
                          {item.total_price_cny === null ? "—" : formatNumber(item.total_price_cny, 0) + " CNY"}
                        </td>
                        <td><span className="ved-order-item-status" data-status={displayStatus}>
                          {displayStatus}
                          <span className="ved-order-chevron" aria-hidden="true" />
                        </span></td>
                      </tr>
                      {selected && (
                        <tr className="ved-order-detail-row">
                          <td colSpan={7}>
                            {(Boolean(problems?.length) || (preparationEditable && item.added_manually)) && (
                              <div className="ved-order-detail-tools">
                                {Boolean(problems?.length) && <ul aria-label="Проблемы позиции">
                                  {problems?.map(problem => <li key={problem}>{problem}</li>)}
                                </ul>}
                                {preparationEditable && item.added_manually && (
                                  <button type="button" className="ved-add-remove" disabled={removingItemId !== null}
                                    aria-label={"Удалить из заказа: " + name} onClick={() => void removeManualItem(item.id)}>
                                    {removingItemId === item.id ? "Удаляем…" : "Удалить из заказа"}
                                  </button>
                                )}
                              </div>
                            )}
                            {expandedItemDetail}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          <footer className="ved-order-pagination">
            <span role="status">{filteredItems.length
              ? `Показано ${pageOffset + 1}–${pageOffset + pageItems.length} из ${filteredItems.length}`
              : "Показано 0 позиций"}
              {filteredItems.length !== items.length && ` · всего в заказе ${items.length}`}
            </span>
            {pageCount > 1 && <nav aria-label="Страницы состава заказа">
              <Button variant="secondary" aria-label="Предыдущая страница" disabled={currentPage === 1}
                onClick={() => changeItemPage(currentPage - 1)}><span aria-hidden="true">‹</span></Button>
              <span aria-label="Номер страницы">{currentPage} / {pageCount}</span>
              <Button variant="secondary" aria-label="Следующая страница" disabled={currentPage === pageCount}
                onClick={() => changeItemPage(currentPage + 1)}><span aria-hidden="true">›</span></Button>
            </nav>}
          </footer>
        </section>

        <aside className="ved-order-sidebar" aria-label="Подготовка заказа">
          <section className="ved-order-panel ved-order-side-panel">
            <h2>Готовность к передаче в ВЭД</h2>
            <p className="ved-order-readiness" aria-live="polite">
              {readyCount !== null ? `${readyCount} из ${eligibleItems.length} позиций готовы`
                : loadingHandoff ? "Проверяем готовность…" : "Готовность не проверена"}
            </p>
            {readyCount !== null && <progress aria-label="Готовность к передаче в ВЭД"
              value={readyCount} max={Math.max(1, eligibleItems.length)} />}
            {commonIssues.length > 0 && <ul className="ved-order-issues">
              {commonIssues.map(([issue, count]) => (
                <li key={issue}>
                  <button type="button" aria-pressed={activeIssue === issue}
                    onClick={() => filterItems(activeIssue === issue ? "all" : "issue:" + issue)}>
                    <span>{issue}</span><strong>{count}</strong>
                    <span className="ved-order-chevron" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>}
            <div className="ved-order-side-actions">
              {problemsByItem.size > 0 && (
                <Button variant="secondary" aria-pressed={itemFilter === "problems"}
                  onClick={() => filterItems(itemFilter === "problems" ? "all" : "problems")}>
                  {itemFilter === "problems" ? "Все позиции" : "Показать проблемы"}
                </Button>
              )}
              <button type="button" className="ved-order-text-button" disabled={loadingHandoff || sendingHandoff}
                onClick={() => void loadHandoffReadiness()}>Проверить</button>
            </div>
            {handoffError && <p className="ved-order-error" role="alert">{handoffError}</p>}
            {handoffMessage && <p role="status">{handoffMessage}</p>}
          </section>

          <section className="ved-order-panel ved-order-side-panel">
            <h2>Загрузка транспорта</h2>
            {chinaVehicle && preparationEditable ? (
              <select aria-label="Транспорт заказа" className="input ved-order-vehicle" value={chinaVehicle.id}
                disabled={changingTransport} onChange={event => void changeChinaVehicle(event.target.value)}>
                {vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.label}</option>)}
              </select>
            ) : <p className="ved-order-transport-caption">
              {chinaVehicle?.label ?? (order.calculation_scenario === "container" ? "Контейнер" : "Фура")}
              {" · "}{targetDays} дней
            </p>}
            {chinaVehicle ? <>
              <strong className="ved-order-volume">{displayNumber(chinaVolume, "shipmentVolume", "", { card: true })} / {chinaVehicle.capacity} м³</strong>
              <progress aria-label="Заполняемость транспорта" value={Math.min(chinaVolume, chinaVehicle.capacity)}
                max={chinaVehicle.capacity} />
              <div className="ved-order-volume-labels">
                <span>Цель {formatNumber(chinaVehicle.capacity - 1.5, 1)}–{chinaVehicle.capacity} м³</span>
                <span>{chinaVolume > chinaVehicle.capacity ? "Превышение" : "Свободно"}{" "}
                  {chinaVolume > chinaVehicle.capacity ? exactSurplus(chinaVolume, chinaVehicle.capacity) : displayNumber(chinaVehicle.capacity - chinaVolume, "shipmentVolume")} м³</span>
              </div>
              {unknownVolume.length > 0 && <p className="ved-order-error">
                Уточните параметры коробов: {unknownVolume.map(item =>
                  item.our_article_snapshot || item.product_name_snapshot).join(", ")}.
              </p>}
              {chinaVolume < chinaVehicle.capacity - 10 && <p>
                До минимальной загрузки {displayNumber(chinaVehicle.capacity - 10 - chinaVolume, "shipmentVolume")} м³
              </p>}
              <p className="ved-order-transport-caption">
                {preparationEditable && <>{targetDays} дней · </>}Укладка по габаритам не проверена
              </p>
            </> : totals && <strong className="ved-order-volume">{formatNumber(totals.total_volume_m3, 2)} м³</strong>}
            <p className="ved-order-transport-caption">Вес {displayNumber(payload.kg, "weight", "", { card: true })} / {formatNumber(payloadKg, 0)} кг{payload.missing ? " · частично" : ""}</p>
            {payload.missing > 0 && <p className="ved-order-error">Нужно проверить вес и количество коробов у {payload.missing} поз.</p>}
            {payload.overweight && <p className="ved-order-error" role="alert">Превышение на {exactSurplus(payload.kg, payloadKg)} кг. Лимит любого транспорта — 20 т.</p>}
            {transportError && <p className="ved-order-error" role="alert">{transportError}</p>}
          </section>

          {(stageIndex >= 0 || dates.length > 0) && (
            <section className="ved-order-panel ved-order-stage-panel" aria-label="Этапы заказа">
              {stageIndex >= 0 && (
                <ol className="ved-order-stages">
                  {orderStages.map((stage, index) => (
                    <li key={stage.label} aria-current={index === stageIndex ? "step" : undefined}><span>{stage.label}</span></li>
                  ))}
                </ol>
              )}
              {dates.length > 0 && (
                <dl className="ved-order-dates">
                  {dates.map(date => <div key={date.label}><dt>{date.label}</dt><dd>{formatDate(date.value)}</dd></div>)}
                </dl>
              )}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
