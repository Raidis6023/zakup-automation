import PageHeader from "../ui/PageHeader";
import type {
  ReactNode,
} from "react";






import WbUnmappedProductsTable
from "../WbUnmappedProductsTable";

import WbProductsTableClient, {
  type WbProductRow,
} from "./WbProductsTableClient";

import "./wb-reference.css";
import "./wb-products-table.css";
import "./wb-reference-top.css";
export const dynamic =
  "force-dynamic";


// ============================================================
// TYPES
// ============================================================

type UnmappedProductRow = {
  nmId: number;
  sellerArticle: string | null;
  productName: string | null;
  brandName: string | null;
  firstSeenAt: string | null;
  sales28Days: number;
  cancelled28Days: number;
  fbwStock: number;
};


type DashboardData = {

  ok:
    boolean;

  calculationKey:
    string;

  marketplace:
    string;


  status: {

    ok:
      boolean;

    label:
      string;

    lastSuccessfulSyncAt:
      string | null;

    ordersLastSuccessAt:
      string | null;

    stocksLastSuccessAt:
      string | null;

    cancellationsLastSuccessAt?:
      string | null;

    stocksAndSalesLastSuccessAt?:
      string | null;

    ordersLastHttpStatus:
      number | null;

    stocksLastHttpStatus:
      number | null;

    stockSnapshotId:
      string | null;

    stockSnapshotAt:
      string | null;

  };


  period: {

    days:
      number;

    dateFrom:
      string;

    dateTo:
      string;

    samePeriodAsOzon:
      boolean;

    note:
      string;

  };


  summary: {

    orderRows:
      number;

    sales28Days:
      number;

    cancelled28Days:
      number;

    fbwStock:
      number;

    toClient:
      number;

    fromClient:
      number;

    physicalProducts:
      number;

    listings:
      number;

  };


  dailySales:
    unknown[];


  products:
    WbProductRow[];


  unmappedProducts:
    UnmappedProductRow[];


  validation: {

    currentUnmapped:
      number;

    mappingRows:
      number;

    duplicateNmId:
      number;

    duplicateSrid:
      number;

    nullIsCancel:
      number;

    ordersOutsideCurrentSnapshot:
      number;

    missingFunnelRows?:
      number;

  };

};


type WbReferenceIconName =
  | "clock"
  | "calendar"
  | "warehouse"
  | "orders"
  | "sales"
  | "cancel"
  | "stock"
  | "products"
  | "listings"
  | "info"
  | "shield";


// ============================================================
// ICONS
// ============================================================

function WbReferenceIcon({
  name,
}: {
  name:
    WbReferenceIconName;
}) {

  if (
    name ===
    "clock"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <circle
          cx="12"
          cy="12"
          r="9"
        />

        <path
          d="M12 7v5l3 2"
        />

      </svg>

    );

  }


  if (
    name ===
    "calendar"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <rect
          x="3"
          y="5"
          width="18"
          height="16"
          rx="2"
        />

        <path
          d="M8 3v4M16 3v4M3 10h18"
        />

      </svg>

    );

  }


  if (
    name ===
    "warehouse"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <path
          d="M3 10 12 4l9 6v10H3Z"
        />

        <path
          d="M8 20v-6h8v6"
        />

      </svg>

    );

  }


  if (
    name ===
      "orders"
    ||
    name ===
      "listings"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <path
          d="M5 4h14v16H5Z"
        />

        <path
          d="M8 8h8M8 12h8M8 16h5"
        />

      </svg>

    );

  }


  if (
    name ===
    "sales"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <path
          d="M4 19V11M10 19V5M16 19V8M22 19V3"
        />

      </svg>

    );

  }


  if (
    name ===
    "cancel"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <circle
          cx="12"
          cy="12"
          r="9"
        />

        <path
          d="m9 9 6 6M15 9l-6 6"
        />

      </svg>

    );

  }


  if (
    name ===
      "stock"
    ||
    name ===
      "products"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <path
          d="M12 3 20 7 12 11 4 7Z"
        />

        <path
          d="M4 7v10l8 4 8-4V7"
        />

        <path
          d="M12 11v10"
        />

      </svg>

    );

  }


  if (
    name ===
    "shield"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >

        <path
          d="M12 3 20 6v6c0 4.5-2.8 7.5-8 9-5.2-1.5-8-4.5-8-9V6Z"
        />

        <path
          d="m9 12 2 2 4-4"
        />

      </svg>

    );

  }


  return (

    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
    >

      <circle
        cx="12"
        cy="12"
        r="9"
      />

      <path
        d="M12 10v6M12 7h.01"
      />

    </svg>

  );

}


// ============================================================
// SUPABASE
// ============================================================

function getSupabaseConfig() {

  const supabaseUrl =
    process.env.SUPABASE_URL
    ??
    (process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL);


  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY
    ??
    process.env.SUPABASE_SECRET_KEY;


  if (
    !supabaseUrl
  ) {

    throw new Error(
      "Не найдена SUPABASE_URL или NEXT_PUBLIC_SUPABASE_URL"
    );

  }


  if (
    !supabaseKey
  ) {

    throw new Error(
      "Не найдена SUPABASE_SERVICE_ROLE_KEY или SUPABASE_SECRET_KEY"
    );

  }


  return {
    supabaseUrl,
    supabaseKey,
  };

}


// ============================================================
// DASHBOARD
// ============================================================

async function getDashboard():
Promise<DashboardData> {

  const {
    supabaseUrl,
    supabaseKey,
  } =
    getSupabaseConfig();


  const response =
    await fetch(
      `${supabaseUrl}/rest/v1/rpc/get_wb_sync_dashboard`,
      {
        method:
          "POST",

        headers: {

          apikey:
            supabaseKey,

          Authorization:
            `Bearer ${supabaseKey}`,

          "Content-Type":
            "application/json",

          Accept:
            "application/json",

        },

        body:
          "{}",

        cache:
          "no-store",
      }
    );


  const text =
    await response.text();


  if (
    !response.ok
  ) {

    throw new Error(
      `Не удалось загрузить WB dashboard. HTTP ${response.status}: ${text}`
    );

  }


  try {

    return JSON.parse(
      text
    ) as
      DashboardData;

  } catch {

    throw new Error(
      "Supabase вернул некорректный JSON для WB dashboard"
    );

  }

}


// ============================================================
// FORMAT
// ============================================================

function formatInteger(
  value:
    number | null | undefined
) {

  const number =
    Number(
      value
      ??
      0
    );


  if (
    !Number.isFinite(
      number
    )
  ) {

    return "0";

  }


  return new Intl.NumberFormat(
    "ru-RU",
    {
      maximumFractionDigits:
        0,
    }
  ).format(
    number
  );

}


function formatDate(
  value:
    string | null | undefined
) {

  if (
    !value
  ) {

    return "—";

  }


  const parts =
    value
      .slice(
        0,
        10
      )
      .split(
        "-"
      );


  if (
    parts.length !==
    3
  ) {

    return value;

  }


  return [
    parts[2],
    parts[1],
    parts[0],
  ].join(
    "."
  );

}


function formatKrasnoyarskDateTime(
  value:
    string | null | undefined
) {

  if (
    !value
  ) {

    return "—";

  }


  const date =
    new Date(
      value
    );


  if (
    !Number.isFinite(
      date.getTime()
    )
  ) {

    return "—";

  }


  return new Intl.DateTimeFormat(
    "ru-RU",
    {

      timeZone:
        "Asia/Krasnoyarsk",

      day:
        "2-digit",

      month:
        "2-digit",

      year:
        "numeric",

      hour:
        "2-digit",

      minute:
        "2-digit",

      second:
        "2-digit",

    }
  ).format(
    date
  );

}


// ============================================================
// PAGE
// ============================================================

export default async function WildberriesPage() {

  let dashboard:
    DashboardData | null =
      null;


  let loadError =
    "";


  const [dashboardResult] = await Promise.allSettled([getDashboard()]);


  if (
    dashboardResult.status ===
      "fulfilled"
  ) {

    dashboard =
      dashboardResult.value;

  } else {

    loadError =
      dashboardResult.reason
        instanceof Error

        ? dashboardResult.reason.message

        : "Не удалось загрузить страницу Wildberries";

  }





  return (

    <main
      className="page wb-reference-page workspace-ui marketplace-sales-page"
    >

      <div
        className="container"
      >

        {/* =====================================================
            ЗАКРЕПЛЁННАЯ ШАПКА WB
            ===================================================== */}

        <PageHeader
          variant="wildberries"
          title="Выгрузка продаж"
          description="Продажи, аналитические отмены и доступные FBW-остатки Wildberries."
        />


        {/* =====================================================
            ERROR
            ===================================================== */}

        {
          loadError

            ? (

              <section
                className="section wb-error-section"
              >

                <div
                  className="wb-error-title"
                >
                  Ошибка загрузки Wildberries
                </div>


                <div
                  className="reason-text wb-error-text"
                >
                  {
                    loadError
                  }
                </div>

              </section>

            )

            :
            null
        }


        {
          dashboard

            ? (

              <>

                {/* =================================================
                    ВЕРХНЯЯ ПЛАШКА
                    ================================================= */}

                <section
                  className="card wb-sync-hero"
                  aria-label="Состояние синхронизации Wildberries"
                >

                  <div
                    className="wb-sync-hero__quarter"
                  >

                    <div
                      className={
                        dashboard.status.ok
                          ? "wb-sync-status-card wb-sync-status-card--success"
                          : "wb-sync-status-card wb-sync-status-card--warning"
                      }
                    >

                      <span
                        className="wb-sync-status-card__icon"
                        aria-hidden="true"
                      >

                        {
                          dashboard.status.ok
                            ? "✓"
                            : "!"
                        }

                      </span>


                      <div
                        className="wb-sync-status-card__content"
                      >

                        <div
                          className="wb-sync-status-card__title"
                        >

                          {
                            dashboard.status.ok
                              ? "Синхронизация завершена"
                              : "Требует проверки"
                          }

                        </div>


                        <div
                          className="wb-sync-status-card__hint"
                        >

                          {
                            dashboard.status.ok
                              ? "Данные Wildberries успешно обновлены"
                              : "Проверьте последнее обновление данных"
                          }

                        </div>

                      </div>

                    </div>

                  </div>


                  <div
                    className="wb-sync-hero__quarter wb-sync-hero__quarter--border"
                  >

                    <div
                      className="wb-sync-fact"
                    >

                      <span
                        className="wb-sync-fact__icon"
                        aria-hidden="true"
                      >

                        <WbReferenceIcon
                          name="clock"
                        />

                      </span>


                      <div
                        className="wb-sync-fact__content"
                      >

                        <div
                          className="wb-sync-fact__label"
                        >
                          Последняя синхронизация
                        </div>


                        <div
                          className="wb-sync-fact__value"
                        >

                          {
                            formatKrasnoyarskDateTime(
                              dashboard.status.lastSuccessfulSyncAt
                            )
                          }

                        </div>


                        <div
                          className="wb-sync-fact__hint"
                        >
                          Красноярское время
                        </div>

                      </div>

                    </div>

                  </div>


                  <div
                    className="wb-sync-hero__quarter wb-sync-hero__quarter--border"
                  >

                    <div
                      className="wb-sync-fact"
                    >

                      <span
                        className="wb-sync-fact__icon"
                        aria-hidden="true"
                      >

                        <WbReferenceIcon
                          name="calendar"
                        />

                      </span>


                      <div
                        className="wb-sync-fact__content"
                      >

                        <div
                          className="wb-sync-fact__label"
                        >
                          Период продаж
                        </div>


                        <div
                          className="wb-sync-fact__value"
                        >

                          {
                            formatDate(
                              dashboard.period.dateFrom
                            )
                          }

                          {" – "}

                          {
                            formatDate(
                              dashboard.period.dateTo
                            )
                          }

                        </div>


                        <div
                          className="wb-sync-fact__hint"
                        >
                          Скользящие 28 дней
                        </div>

                      </div>

                    </div>

                  </div>


                </section>


                {/* =================================================
                    KPI
                    ================================================= */}

                <section
                  className="summary-grid wb-summary-grid"
                >

                  <SummaryCard
                    icon="sales"
                    tone="green"
                    label="Продажи за 28 дней"
                    value={
                      formatInteger(
                        dashboard.summary.sales28Days
                      )
                    }
                    caption="Продано товаров, шт."
                  />


                  <SummaryCard
                    icon="cancel"
                    tone="red"
                    label="Отмены"
                    value={
                      formatInteger(
                        dashboard.summary.cancelled28Days
                      )
                    }
                    caption="Отмены, шт."
                  />


                  <SummaryCard
                    icon="stock"
                    tone="purple"
                    label="Остаток FBW"
                    value={
                      formatInteger(
                        dashboard.summary.fbwStock
                      )
                    }
                    caption="Доступно на складах WB, шт."
                  />


                  <SummaryCard
                    icon="products"
                    tone="blue"
                    label="Связанных ЕНОТ"
                    value={
                      formatInteger(
                        dashboard.summary.physicalProducts
                      )
                    }
                    caption="Карточек, связанных с ЕНОТ"
                  />


                  <SummaryCard
                    icon="listings"
                    tone="orange"
                    label="Артикулов WB"
                    value={
                      formatInteger(
                        dashboard.summary.listings
                      )
                    }
                    caption="Активных карточек Wildberries"
                  />

                </section>

                {/* PRODUCTS */}

                <WbProductsTableClient
                  items={
                    dashboard.products
                  }
                />

                {/* UNMAPPED */}

                <WbUnmappedProductsTable
                  rows={
                    dashboard.unmappedProducts
                    ??
                    []
                  }
                />

              </>

            )

            :
            null
        }

      </div>

    </main>

  );

}


// ============================================================
// SUMMARY CARD
// ============================================================

function SummaryCard({
  icon,
  tone,
  label,
  value,
  caption,
}: {

  icon:
    WbReferenceIconName;

  tone:
    "green"
    |
    "red"
    |
    "purple"
    |
    "blue"
    |
    "orange";

  label:
    string;

  value:
    ReactNode;

  caption:
    ReactNode;

}) {

  return (

    <div
      className="card wb-summary-card"
    >

      <span
        className={
          `wb-summary-icon wb-summary-icon--${tone}`
        }
      >

        <WbReferenceIcon
          name={
            icon
          }
        />

      </span>


      <div
        className="wb-summary-copy"
      >

        <div
          className="card-label"
        >
          {
            label
          }
        </div>


        <div
          className="big-number"
        >
          {
            value
          }
        </div>


        <div
          className="muted"
        >
          {
            caption
          }
        </div>

      </div>

    </div>

  );

}


