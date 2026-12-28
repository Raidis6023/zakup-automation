import PageHeader from "../ui/PageHeader";
import { getSupabaseConfig, supabaseGet, getLatestReplenishmentRun, type ReplenishmentRun } from "./replenishment-data";
import WorkspaceCollapsiblePanel
from "../WorkspaceCollapsiblePanel";



import OzonProductsTableClient, {
  type OzonClusterDetailRow,
  type OzonProductRow,
} from "./OzonProductsTableClient";

import OzonUnlinkedProductsClient, {
  type OzonUnlinkedProductRow,
} from "./OzonUnlinkedProductsClient";

import "./ozon-reference.css";


export const dynamic =
  "force-dynamic";

// Long-running atomic Ozon synchronization uses the existing 300s cron limit.
export const maxDuration = 300;


// ============================================================
// ТИПЫ
// ============================================================

type LatestSync = {
  id: string;
  date_from: string;
  date_to: string;
  completed_days: number;
  status: string;
  postings_received: number;
  cancelled_postings: number;
  aggregated_rows_saved: number;
  created_at: string;
};


type Summary = {
  active_listing_rows: number;
  active_master_codes: number;
  sales_28_days: number;
  cancelled_28_days: number;
  stock_quantity: number;
};


type DailySalesRow = {
  sale_date: string;
  rows_count: number;
  sales_quantity: number;
  cancelled_quantity: number;
};


type ListingRow = {
  product_id: string;
  offer_id: string | null;
  ozon_product_id: string | number | null;
  name: string | null;
};


type ProductRow = {
  master_code: string;
  product_name: string | null;
  listing_count: number;
  listings: ListingRow[];
  sales_28_days: number;
  cancelled_28_days: number;
  average_sales_per_day: number;
  stock_quantity: number;
  stock_days: number | null;
};


type DashboardData = {
  latest_sync: LatestSync | null;
  stock_snapshot_date: string | null;
  summary: Summary | null;
  daily_sales: DailySalesRow[];
  products: ProductRow[];
};


type ReplenishmentItem = {
  product_id: string;
  offer_id: string | null;
  product_name: string | null;
  ozon_sku: string | null;
  cluster_id: string;
  cluster_name: string | null;
  sales_28_days: number;
  cancelled_28_days: number;
  avg_sales_per_day: number;
  stock_quantity: number;
  coverage_days: number | null;
};


type ReplenishmentData = {
  run: ReplenishmentRun | null;
  items: ReplenishmentItem[];
};


type OzonReferenceIconName =
  | "clock"
  | "calendar"
  | "warehouse"
  | "postings"
  | "sales"
  | "cancel"
  | "stock"
  | "products"
  | "listings"
  | "info"
  | "shield";


// ============================================================
// ИКОНКИ
// ============================================================

function OzonReferenceIcon({
  name,
}: {
  name:
    OzonReferenceIconName;
}) {

  if (
    name === "clock"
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
    name === "calendar"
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
    name === "warehouse"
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
    name === "postings"
    ||
    name === "listings"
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
    name === "sales"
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
    name === "cancel"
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
    name === "stock"
    ||
    name === "products"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          d="
            M12 3
            20 7
            12 11
            4 7
            Z
          "
        />

        <path
          d="
            M4 7
            v10
            l8 4
            8-4
            V7
          "
        />

        <path
          d="M12 11v10"
        />
      </svg>

    );

  }


  if (
    name === "shield"
  ) {

    return (

      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        width="21"
        height="21"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 3 20 6v6c0 4.5-2.8 7.5-8 9-5.2-1.5-8-4.5-8-9V6Z" />
        <path d="m9 12 2 2 4-4" />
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
// ФОРМАТИРОВАНИЕ
// ============================================================

function formatNumber(
  value:
    number
    |
    null
    |
    undefined
) {

  if (
    value === null
    ||
    value === undefined
  ) {

    return "—";

  }


  return new Intl.NumberFormat(
    "ru-RU"
  ).format(
    value
  );

}


function formatDate(
  value:
    string
    |
    null
    |
    undefined
) {

  if (!value) {

    return "—";

  }


  const [
    year,
    month,
    day,
  ] =
    value
      .slice(
        0,
        10
      )
      .split(
        "-"
      );


  if (
    !year
    ||
    !month
    ||
    !day
  ) {

    return value;

  }


  return `${day}.${month}.${year}`;

}


function formatDateTimeKrasnoyarsk(
  value:
    string
    |
    null
    |
    undefined
) {

  if (!value) {

    return "—";

  }


  const date =
    new Date(
      value
    );


  if (
    Number.isNaN(
      date.getTime()
    )
  ) {

    return value;

  }


  return new Intl.DateTimeFormat(
    "ru-RU",
    {
      timeZone:
        "Asia/Krasnoyarsk",

      year:
        "numeric",

      month:
        "2-digit",

      day:
        "2-digit",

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
// SUPABASE CONFIG
// ============================================================

// ============================================================
// DASHBOARD
// ============================================================

async function getOzonDashboard():
  Promise<DashboardData> {

  const {
    supabaseUrl,
    supabaseSecretKey,
  } =
    getSupabaseConfig();


  const response =
    await fetch(
      `${supabaseUrl}/rest/v1/rpc/get_ozon_sync_dashboard`,
      {
        method:
          "POST",

        headers: {
          apikey:
            supabaseSecretKey,

          Authorization:
            `Bearer ${supabaseSecretKey}`,

          "Content-Type":
            "application/json",

          Accept:
            "application/json",
        },

        body:
          JSON.stringify(
            {}
          ),

        cache:
          "no-store",
      }
    );


  const text =
    await response.text();


  if (!response.ok) {

    throw new Error(
      `Supabase RPC error ${response.status}: ${text}`
    );

  }


  return JSON.parse(
    text
  ) as
    DashboardData;

}


// ============================================================
// ПОСЛЕДНИЙ УСПЕШНЫЙ РАСЧЁТ FBO
// ============================================================

async function getLatestReplenishment(): Promise<ReplenishmentData> {
  const { supabaseUrl } = getSupabaseConfig();
  const run = await getLatestReplenishmentRun();

  if (!run) {

    return {
      run:
        null,

      items:
        [],
    };

  }


  const items:
    ReplenishmentItem[] =
      [];


  const pageSize =
    1000;


  for (
    let offset = 0;
    offset < 100000;
    offset += pageSize
  ) {

    const itemsUrl =
      new URL(
        `${supabaseUrl}/rest/v1/ozon_fbo_replenishment_items`
      );


    itemsUrl.searchParams.set(
      "select",
      [
        "product_id",
        "offer_id",
        "product_name",
        "ozon_sku",
        "cluster_id",
        "cluster_name",
        "sales_28_days",
        "cancelled_28_days",
        "avg_sales_per_day",
        "stock_quantity",
        "coverage_days",
      ].join(
        ","
      )
    );


    itemsUrl.searchParams.set(
      "calculation_run_id",
      `eq.${run.id}`
    );


    itemsUrl.searchParams.set(
      "order",
      "product_id.asc,cluster_name.asc,cluster_id.asc"
    );


    itemsUrl.searchParams.set(
      "limit",
      String(
        pageSize
      )
    );


    itemsUrl.searchParams.set(
      "offset",
      String(
        offset
      )
    );


    const page =
      await supabaseGet<
        ReplenishmentItem[]
      >(
        itemsUrl
      );


    items.push(
      ...page
    );


    if (
      page.length <
      pageSize
    ) {

      break;

    }

  }


  return {
    run,
    items,
  };

}


// ============================================================
// ТОВАРЫ OZON БЕЗ MASTER_CODE
// ============================================================

async function getOzonUnlinkedProducts():
  Promise<OzonUnlinkedProductRow[]> {

  const {
    supabaseUrl,
  } =
    getSupabaseConfig();


  const url =
    new URL(
      `${supabaseUrl}/rest/v1/ozon_unlinked_products`
    );


  url.searchParams.set(
    "select",
    [
      "id",
      "offer_id",
      "ozon_product_id",
      "ozon_sku",
      "name",
      "first_seen_at",
      "last_seen_at",
    ].join(
      ","
    )
  );


  url.searchParams.set(
    "status",
    "eq.pending"
  );


  url.searchParams.set(
    "order",
    "first_seen_at.desc"
  );


  url.searchParams.set(
    "limit",
    "1000"
  );


  return supabaseGet<
    OzonUnlinkedProductRow[]
  >(
    url
  );

}


// ============================================================
// СОБИРАЕМ ДЕТАЛИ ПО MASTER_CODE
// ============================================================

function buildClusterRowsByMasterCode(
  products:
    ProductRow[],

  replenishmentItems:
    ReplenishmentItem[]
):
  Record<
    string,
    OzonClusterDetailRow[]
  > {

  const productIndex =
    new Map<
      string,
      {
        masterCode:
          string;

        ozonProductId:
          string
          |
          number
          |
          null;
      }
    >();


  for (
    const product
    of products
  ) {

    for (
      const listing
      of product.listings
      ??
      []
    ) {

      if (
        !listing.product_id
      ) {

        continue;

      }


      productIndex.set(
        listing.product_id,
        {
          masterCode:
            product.master_code,

          ozonProductId:
            listing.ozon_product_id
            ??
            null,
        }
      );

    }

  }


  const result:
    Record<
      string,
      OzonClusterDetailRow[]
    > =
      {};


  for (
    const item
    of replenishmentItems
  ) {

    const mapping =
      productIndex.get(
        item.product_id
      );


    if (!mapping) {

      continue;

    }


    if (
      !result[
        mapping.masterCode
      ]
    ) {

      result[
        mapping.masterCode
      ] =
        [];

    }


    result[
      mapping.masterCode
    ].push(
      {
        product_id:
          item.product_id,

        offer_id:
          item.offer_id,

        ozon_product_id:
          mapping.ozonProductId,

        ozon_sku:
          item.ozon_sku,

        cluster_id:
          item.cluster_id,

        cluster_name:
          item.cluster_name,

        sales_28_days:
          Number(
            item.sales_28_days
            ??
            0
          ),

        cancelled_28_days:
          Number(
            item.cancelled_28_days
            ??
            0
          ),

        average_sales_per_day:
          Number(
            item.avg_sales_per_day
            ??
            0
          ),

        stock_quantity:
          Number(
            item.stock_quantity
            ??
            0
          ),

        stock_days:
          item.coverage_days ===
            null

            ? null

            : Number(
                item.coverage_days
              ),
      }
    );

  }


  return result;

}


// ============================================================
// СТРАНИЦА OZON
// ============================================================

async function listingSkus(){
  const url=new URL(getSupabaseConfig().supabaseUrl+"/rest/v1/ozon_resolved_skus");
  url.search=new URLSearchParams({select:"sku,offer_id,master_code",account_key:"eq.main",order:"sku.asc",limit:"1000"}).toString();
  const byOffer=new Map<string,Set<string>>();
  for(let offset=0;;offset+=1000){
    url.searchParams.set("offset",String(offset));
    const page=await supabaseGet<{sku:string;offer_id:string|null;master_code:string|null}[]>(url);
    for(const row of page){
      if(!row.offer_id||!row.master_code)continue;
      const key=JSON.stringify([row.master_code,row.offer_id]);
      const skus=byOffer.get(key)??new Set<string>();
      skus.add(row.sku);
      byOffer.set(key,skus);
    }
    if(page.length<1000)return byOffer;
  }
}

export default async function OzonPage() {

  let dashboard:
    DashboardData
    |
    null =
      null;


  let dashboardError:
    string
    |
    null =
      null;


  let replenishment:
    ReplenishmentData =
      {
        run:
          null,

        items:
          [],
      };


  let replenishmentError:
    string
    |
    null =
      null;


  let unlinkedProducts:
    OzonUnlinkedProductRow[] =
      [];


  let unlinkedProductsError:
    string
    |
    null =
      null;


  const [
    dashboardResult,
    replenishmentResult,
    unlinkedProductsResult,
    skuResult,
  ] =
    await Promise.allSettled([
      getOzonDashboard(),
      getLatestReplenishment(),
      getOzonUnlinkedProducts(),
      listingSkus(),
    ]);


  if (
    dashboardResult.status ===
      "fulfilled"
  ) {

    dashboard =
      dashboardResult.value;

  } else {

    dashboardError =

      dashboardResult.reason
        instanceof Error

        ? dashboardResult.reason.message

        : String(
            dashboardResult.reason
          );

  }


  if (
    replenishmentResult.status ===
      "fulfilled"
  ) {

    replenishment =
      replenishmentResult.value;

  } else {

    replenishmentError =

      replenishmentResult.reason
        instanceof Error

        ? replenishmentResult.reason.message

        : String(
            replenishmentResult.reason
          );

  }


  if (
    unlinkedProductsResult.status ===
      "fulfilled"
  ) {

    unlinkedProducts =
      unlinkedProductsResult.value;

  } else {

    unlinkedProductsError =

      unlinkedProductsResult.reason
        instanceof Error

        ? unlinkedProductsResult.reason.message

        : String(
            unlinkedProductsResult.reason
          );

  }


  const latestSync =
    dashboard
      ?.latest_sync
    ??
    null;


  const summary =
    dashboard
      ?.summary
    ??
    null;




  const skuByProduct = new Map<string, Set<string>>();
  for (const row of replenishment.items) {
    if (!row.product_id || !row.ozon_sku) continue;
    const values=skuByProduct.get(row.product_id) ?? new Set<string>();
    values.add(String(row.ozon_sku));
    skuByProduct.set(row.product_id, values);
  }
  const products = (dashboard?.products ?? []).map(product=>({
    ...product, listings:(product.listings??[]).map(listing=>({
      ...listing, ozon_sku: [...(skuByProduct.get(listing.product_id) ??
        (skuResult.status==="fulfilled"?skuResult.value.get(JSON.stringify([product.master_code,listing.offer_id])):null) ?? [])].sort().join(", ") || null,
    })),
  }));


  const clusterRowsByMasterCode =
    buildClusterRowsByMasterCode(
      products,
      replenishment.items
    );


  return (

    <main
      className=
        "page ozon-reference-page marketplace-sales-page"
    >

      <div
        className=
          "container"
      >

        {/* ===================================
            HEADER
            =================================== */}

        <PageHeader
          variant="ozon"
          title="Выгрузка продаж"
          description="FBO-продажи, отмены и доступные остатки Ozon."
        />


        {/* ===================================
            ERRORS
            =================================== */}

        {
          dashboardError

            ? (

              <section
                className=
                  "section ozon-error-section"
              >

                <div
                  className=
                    "ozon-error-title"
                >
                  Ошибка загрузки данных Ozon
                </div>


                <div
                  className=
                    "reason-text ozon-error-text"
                >
                  {
                    dashboardError
                  }
                </div>

              </section>

            )

            : null
        }


        {
          replenishmentError

            ? (

              <section
                className=
                  "section ozon-error-section"
              >

                <div
                  className=
                    "ozon-error-title"
                >
                  Ошибка загрузки расчёта FBO
                </div>


                <div
                  className=
                    "reason-text ozon-error-text"
                >
                  {
                    replenishmentError
                  }
                </div>

              </section>

            )

            : null
        }


        {/* Состояние автоматической синхронизации */}
        <section className="card ozon-sync-hero" aria-label="Состояние данных Ozon">
          <div className="ozon-sync-hero-quarter">
            <div className={latestSync?.status === "success"
              ? "ozon-sync-hero-status ozon-sync-hero-status--success"
              : "ozon-sync-hero-status ozon-sync-hero-status--warning"}>
              <span className="ozon-sync-hero-status-icon" aria-hidden="true">
                {latestSync?.status === "success" ? "✓" : "!"}
              </span>
              <div className="ozon-sync-hero-status-copy">
                <strong>{latestSync?.status === "success"
                  ? "Синхронизация завершена"
                  : "Нужно проверить данные"}</strong>
                <span>{latestSync?.status === "success"
                  ? "Данные Ozon успешно обновлены"
                  : "Нет подтверждённой успешной загрузки продаж"}</span>
              </div>
            </div>
          </div>
          <div className="ozon-sync-hero-quarter ozon-sync-hero-quarter--border">
            <div className="ozon-sync-hero-fact">
              <span className="ozon-sync-hero-fact-icon" aria-hidden="true">
                <OzonReferenceIcon name="clock" />
              </span>
              <div>
                <span className="ozon-sync-hero-fact-label">Последняя синхронизация</span>
                <strong>{formatDateTimeKrasnoyarsk(latestSync?.created_at)}</strong>
                <span className="ozon-sync-hero-fact-hint">Снимок остатков: {formatDate(dashboard?.stock_snapshot_date)}</span>
              </div>
            </div>
          </div>
          <div className="ozon-sync-hero-quarter ozon-sync-hero-quarter--border">
            <div className="ozon-sync-hero-fact">
              <span className="ozon-sync-hero-fact-icon" aria-hidden="true">
                <OzonReferenceIcon name="calendar" />
              </span>
              <div>
                <span className="ozon-sync-hero-fact-label">Период продаж</span>
                <strong>{latestSync
                  ? `${formatDate(latestSync.date_from)} – ${formatDate(latestSync.date_to)}`
                  : "—"}</strong>
                <span className="ozon-sync-hero-fact-hint">Скользящие 28 дней</span>
              </div>
            </div>
          </div>

        </section>

        {/* ===================================
            SUMMARY
            =================================== */}

        <section
          className=
            "summary-grid ozon-summary-grid"
        >

          <SummaryCard
            icon="sales"
            tone="green"
            label="Продажи за 28 дней"
            value={
              formatNumber(
                summary
                  ?.sales_28_days
              )
            }
            hint="шт., без отмен"
          />


          <SummaryCard
            icon="cancel"
            tone="red"
            label="Отмены"
            value={
              formatNumber(
                summary
                  ?.cancelled_28_days
              )
            }
            hint="шт. отдельно от продаж"
          />


          <SummaryCard
            icon="stock"
            tone="blue"
            label="Остаток FBO"
            value={
              formatNumber(
                summary
                  ?.stock_quantity
              )
            }
            hint="доступно к продаже"
          />


          <SummaryCard
            icon="products"
            tone="purple"
            label="Физических товаров"
            value={
              formatNumber(
                summary
                  ?.active_master_codes
              )
            }
            hint="по master_code"
          />


          <SummaryCard
            icon="listings"
            tone="orange"
            label="Размещений"
            value={
              formatNumber(
                summary
                  ?.active_listing_rows
              )
            }
            hint="активных строк products"
          />

        </section>

        {/* PRODUCTS */}

        <section className="section ozon-products-section marketplace-sales-products">
          <OzonProductsTableClient
            products={
              products as
                OzonProductRow[]
            }

            clusterRowsByMasterCode={
              clusterRowsByMasterCode
            }
            calculationLabel={
              replenishment.run
                ? `Расшифровка по расчёту ${replenishment.run.calculation_version} от ${formatDateTimeKrasnoyarsk(replenishment.run.created_at)}`
                : undefined
            }
          />
        </section>

        {/* UNLINKED */}

        <WorkspaceCollapsiblePanel
          tone="ozon"
          icon="unlinked"
          title="Товары без ЕНОТ"
          subtitle="Новые товары Ozon, которые система пока не смогла привязать к физическому товару."
          meta={
            unlinkedProducts.length > 0
              ? `Требуют привязки: ${unlinkedProducts.length}`
              : "Все товары привязаны"
          }
          className="ozon-unlinked-section marketplace-sales-unlinked"
        >

          <div
            className=
              "ozon-unlinked-content"
          >

            {
              unlinkedProductsError

                ? (

                  <div
                    className=
                      "ozon-error-text"
                  >
                    Не удалось загрузить список:{" "}
                    {
                      unlinkedProductsError
                    }
                  </div>

                )

                : (

                  <OzonUnlinkedProductsClient
                    products={
                      unlinkedProducts
                    }
                  />

                )
            }

          </div>

        </WorkspaceCollapsiblePanel>



      </div>

    </main>

  );

}


// ============================================================
// INFO CARD
// ============================================================


// ============================================================
// SUMMARY CARD
// ============================================================

function SummaryCard({
  icon,
  tone,
  label,
  value,
  hint,
}: {
  icon:
    OzonReferenceIconName;

  tone:
    "blue"
    |
    "green"
    |
    "red"
    |
    "purple"
    |
    "orange";

  label:
    string;

  value:
    string;

  hint:
    string;
}) {

  return (

    <div
      className=
        "card ozon-summary-card"
    >

      <span
        className={
          `ozon-summary-icon ozon-summary-icon--${tone}`
        }
      >

        <OzonReferenceIcon
          name={
            icon
          }
        />

      </span>


      <div
        className=
          "ozon-summary-copy"
      >

        <div
          className=
            "card-label"
        >
          {
            label
          }
        </div>


        <div
          className=
            "big-number"
        >
          {
            value
          }
        </div>


        <div
          className=
            "muted"
        >
          {
            hint
          }
        </div>

      </div>

    </div>

  );

}
