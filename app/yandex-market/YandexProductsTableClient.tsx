"use client";

import MarketplaceSalesBreakdown from "../ui/MarketplaceSalesBreakdown";
import { formatSalesNumber } from "../ui/marketplace-sales-format";

import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";


// ============================================================
// TYPES
// ============================================================

export type YandexWarehouseMetric = {
  warehouseId:
    number
    | null;

  warehouseName:
    string;

  sales:
    number;

  cancellations:
    number;

  stock:
    number;
};


export type YandexProductsTableItem = {
  id:
    number;

  master_code:
    string
    | null;

  name:
    string;

  offer_id:
    string;

  market_sku:
    string
    | null;

  sales:
    number;

  cancellations:
    number;

  stock:
    number;

  warehouses:
    YandexWarehouseMetric[];
};


// ============================================================
// SORT
// ============================================================

type SortKey =
  | "master_code"
  | "market_sku"
  | "name"
  | "offer_id"
  | "sales"
  | "average"
  | "cancellations"
  | "stock"
  | "stock_days";


type SortDirection =
  | "asc"
  | "desc";


type SortValue =
  | string
  | number
  | null;


const DEFAULT_SORT_KEY:
  SortKey =
    "sales";


const DEFAULT_SORT_DIRECTION:
  SortDirection =
    "desc";


// ============================================================
// CALCULATED VALUES
// ============================================================

function getAverage(
  item:
    YandexProductsTableItem,

  periodDays:
    number
) {

  if (
    periodDays <=
    0
  ) {

    return 0;

  }


  return item.sales
    /
    periodDays;

}


function getStockDays(
  item:
    YandexProductsTableItem,

  periodDays:
    number
):
number | null {

  const average =
    getAverage(
      item,
      periodDays
    );


  if (
    average <=
    0
  ) {

    return null;

  }


  return item.stock
    /
    average;

}


// ============================================================
// FIRST CLICK DIRECTION
// ============================================================

function getInitialDirection(
  key:
    SortKey
):
SortDirection {

  if (
    key ===
      "master_code"
    ||
    key ===
      "market_sku"
    ||
    key ===
      "name"
    ||
    key ===
      "offer_id"
  ) {

    return "asc";

  }


  return "desc";

}


// ============================================================
// SORT VALUE
// ============================================================

function getSortValue(
  item:
    YandexProductsTableItem,

  key:
    SortKey,

  periodDays:
    number
):
SortValue {

  switch (
    key
  ) {

    case "master_code":

      return item.master_code;


    case "market_sku":

      return item.market_sku;


    case "name":

      return item.name;


    case "offer_id":

      return item.offer_id;


    case "sales":

      return item.sales;


    case "average":

      return getAverage(
        item,
        periodDays
      );


    case "cancellations":

      return item.cancellations;


    case "stock":

      return item.stock;


    case "stock_days":

      return getStockDays(
        item,
        periodDays
      );

  }

}


// ============================================================
// COMPARE
// ============================================================

function compareValues(
  left:
    SortValue,

  right:
    SortValue,

  direction:
    SortDirection
) {

  /*
   * Пустые значения всегда внизу.
   */

  if (
    left ===
      null
    &&
    right ===
      null
  ) {

    return 0;

  }


  if (
    left ===
    null
  ) {

    return 1;

  }


  if (
    right ===
    null
  ) {

    return -1;

  }


  let result =
    0;


  if (
    typeof left ===
      "number"
    &&
    typeof right ===
      "number"
  ) {

    result =
      left
      -
      right;

  } else {

    result =
      String(
        left
      ).localeCompare(
        String(
          right
        ),
        [
          "ru",
          "en",
        ],
        {
          numeric:
            true,

          sensitivity:
            "base",
        }
      );

  }


  return direction ===
    "asc"

    ? result

    : -result;

}


// ============================================================
// COMPONENT
// ============================================================

export default function YandexProductsTableClient({
  items,
  periodDays,
}: {
  items:
    YandexProductsTableItem[];

  periodDays:
    number;
}) {

  const [selectedProductId, setSelectedProductId] = useState<number | null>(null);
  const selectedProduct = items.find(item => item.id === selectedProductId);

  const [
    sortKey,
    setSortKey,
  ] =
    useState<SortKey>(
      DEFAULT_SORT_KEY
    );


  const [
    sortDirection,
    setSortDirection,
  ] =
    useState<SortDirection>(
      DEFAULT_SORT_DIRECTION
    );


  const [
    notificationFocus,
    setNotificationFocus,
  ] =
    useState<
      string
      |
      null
    >(
      null
    );


  useEffect(
    () => {

      const params =
        new URLSearchParams(
          window.location.search
        );

      const focus =
        params.get(
          "focusStockDays"
        );

      if (
        focus
      ) {

        setNotificationFocus(
          focus
        );

      }

    },
    []
  );


  // ==========================================================
  // SORTED ITEMS
  // ==========================================================

  const sortedItems =
    useMemo(
      () => {

        const nextItems =
          [
            ...items,
          ];


        nextItems.sort(
          (
            left,
            right
          ) => {

            const result =
              compareValues(
                getSortValue(
                  left,
                  sortKey,
                  periodDays
                ),

                getSortValue(
                  right,
                  sortKey,
                  periodDays
                ),

                sortDirection
              );


            if (
              result !==
              0
            ) {

              return result;

            }


            return left.offer_id
              .localeCompare(
                right.offer_id,
                [
                  "ru",
                  "en",
                ],
                {
                  numeric:
                    true,

                  sensitivity:
                    "base",
                }
              );

          }
        );


        return nextItems;

      },
      [
        items,
        periodDays,
        sortKey,
        sortDirection,
      ]
    );


  useEffect(
    () => {

      if (
        !notificationFocus
      ) {

        return;

      }

      const row =
        Array.from(
          document.querySelectorAll<
            HTMLElement
          >(
            "[data-ym-focus-key]"
          )
        ).find(
          element =>
            element.dataset
              .ymFocusKey ===
              notificationFocus
        );

      if (
        !row
      ) {

        return;

      }

      const url =
        new URL(
          window.location.href
        );

      url.searchParams.delete(
        "focusStockDays"
      );

      window.history.replaceState(
        {},
        "",
        `${url.pathname}${url.search}${url.hash}`
      );

      window.requestAnimationFrame(
        () => {

          row.scrollIntoView({
            behavior:
              "smooth",

            block:
              "center",
          });

        }
      );

      const timer =
        window.setTimeout(
          () => {

            setNotificationFocus(
              null
            );

          },
          10_000
        );

      return () => {

        window.clearTimeout(
          timer
        );

      };

    },
    [
      notificationFocus,
      sortedItems,
    ]
  );


  // ==========================================================
  // CHANGE SORT
  // ==========================================================

  function changeSort(
    key:
      SortKey
  ) {

    if (
      key ===
      sortKey
    ) {

      setSortDirection(
        current =>
          current ===
            "desc"

            ? "asc"

            : "desc"
      );


      return;

    }


    setSortKey(
      key
    );


    setSortDirection(
      getInitialDirection(
        key
      )
    );

  }


  return (
    <div
      className=
        "ym-products-table-shell"
    >

      <div
        className=
          "ym-products-table"
      >

        {/* ===================================
            HEADER
            =================================== */}

        <div
          className=
            "ym-products-grid ym-products-table-header"
        >

          <SortableHeader
            label="ЕНОТ"

            sortKey=
              "master_code"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="left"
          />


          <SortableHeader
            label="SKU"

            sortKey=
              "market_sku"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="left"
          />


          <SortableHeader
            label="Товар"

            sortKey="name"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="left"
          />


          <SortableHeader
            label="Артикул"

            sortKey=
              "offer_id"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="left"
          />


          <SortableHeader
            label={`Продажи ${periodDays} дн.`}

            sortKey="sales"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="center"
          />


          <SortableHeader
            label="Среднее / день"

            sortKey="average"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="center"
          />


          <SortableHeader
            label="Отмены"

            sortKey=
              "cancellations"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="center"
          />


          <SortableHeader
            label="Остаток"

            sortKey="stock"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="center"
          />


          <SortableHeader
            label="Дней запаса"

            sortKey=
              "stock_days"

            currentKey={
              sortKey
            }

            direction={
              sortDirection
            }

            onSort={
              changeSort
            }

            align="center"
          />

        </div>


        {/* ===================================
            ROWS
            =================================== */}

        {
          sortedItems.map(
            item => {

              const average =
                getAverage(
                  item,
                  periodDays
                );


              const stockDays =
                getStockDays(
                  item,
                  periodDays
                );


              return (
                <div
                  key={
                    item.id
                  }

                  className={
                    notificationFocus ===
                      item.offer_id

                      ? "ym-product-details ym-product-details--notification-focus"

                      : "ym-product-details"
                  }

                  data-ym-focus-key={
                    item.offer_id
                  }
                >

                  <button type="button" className="ym-products-grid ym-product-summary"
                    aria-haspopup="dialog" aria-label={`Склады товара «${item.name || item.offer_id}»`}
                    onClick={() => setSelectedProductId(item.id)}>

                    <MainCell
                      strong
                    >

                      <span className="marketplace-sales-enot">{item.master_code || "—"}</span>

                    </MainCell>


                    <MainCell
                      strong
                      text
                    >
                      {
                        item.market_sku
                        ??
                        "—"
                      }
                    </MainCell>


                    <MainCell
                      strong
                      text
                    >
                      {item.name}
                    </MainCell>


                    <MainCell text className="marketplace-sales-article">
                      {item.offer_id}
                    </MainCell>


                    <MainCell
                      numeric
                      strong
                    >
                      {
                        formatSalesNumber(
                          item.sales
                        )
                      }
                    </MainCell>


                    <MainCell numeric>
                      {
                        formatSalesNumber(average, 2)
                      }
                    </MainCell>


                    <MainCell numeric>
                      {
                        formatSalesNumber(
                          item.cancellations
                        )
                      }
                    </MainCell>


                    <MainCell
                      numeric
                      strong
                    >
                      {
                        formatSalesNumber(
                          item.stock
                        )
                      }
                    </MainCell>


                    <MainCell
                      numeric
                      strong

                      className={
                        notificationFocus ===
                          item.offer_id

                          ? "ym-products-stock-days--notification-focus"

                          : undefined
                      }
                    >
                      {
                        formatSalesNumber(stockDays, 1)
                      }
                    </MainCell>

                  </button>
                </div>
              );

            }
          )
        }

      </div>

      {selectedProduct && (
        <MarketplaceSalesBreakdown by="warehouse" productName={selectedProduct.name || selectedProduct.offer_id}
          article={selectedProduct.offer_id} enot={selectedProduct.master_code} periodDays={periodDays}
          rows={selectedProduct.warehouses.map(warehouse => ({
            key: warehouse.warehouseId === null ? `name:${warehouse.warehouseName}` : `id:${warehouse.warehouseId}`,
            name: warehouse.warehouseName, sales: warehouse.sales, daily: periodDays > 0 ? warehouse.sales / periodDays : 0,
            cancelled: warehouse.cancellations, stock: warehouse.stock,
          }))}
          onClose={() => setSelectedProductId(null)} />
      )}
    </div>
  );

}


// ============================================================
// SORTABLE HEADER
// ============================================================

function SortableHeader({
  label,
  sortKey,
  currentKey,
  direction,
  onSort,
  align,
}: {
  label:
    string;

  sortKey:
    SortKey;

  currentKey:
    SortKey;

  direction:
    SortDirection;

  onSort:
    (
      key:
        SortKey
    ) => void;

  align:
    "left"
    | "center";
}) {

  const active =
    sortKey ===
    currentKey;


  const ariaSort:
    "ascending"
    | "descending"
    | "none" =

      active

        ? direction ===
          "desc"

          ? "descending"

          : "ascending"

        : "none";


  return (
    <div
      role="columnheader"

      aria-sort={
        ariaSort
      }

      className=
        "ym-products-header-cell"
    >

      <button
        type="button"

        className={
          [
            "ym-products-sort-button",

            align ===
              "center"

              ? "ym-products-sort-button--center"

              : "ym-products-sort-button--left",

            active

              ? "ym-products-sort-button--active"

              : "",
          ]
            .filter(
              Boolean
            )
            .join(
              " "
            )
        }

        onClick={
          () =>
            onSort(
              sortKey
            )
        }
      >

        <span>
          {label}
        </span>


        {
          active

            ? (
              <span
                className=
                  "ym-products-sort-indicator"

                aria-hidden="true"
              >
                {
                  direction ===
                    "desc"

                    ? "↓"

                    : "↑"
                }
              </span>
            )

            : null
        }

      </button>

    </div>
  );

}


// ============================================================
// MAIN CELL
// ============================================================

function MainCell({
  children,
  numeric = false,
  strong = false,
  text = false,
  className,
}: {
  children:
    ReactNode;

  numeric?:
    boolean;

  strong?:
    boolean;

  text?:
    boolean;

  className?:
    string;
}) {

  return (
    <span
      className={
        [
          "ym-products-main-cell",

          numeric
            ? "ym-products-main-cell--numeric"
            : "",

          strong
            ? "ym-products-main-cell--strong"
            : "",

          text
            ? "ym-products-main-cell--text"
            : "",

          className
          ??
          "",
        ]
          .filter(
            Boolean
          )
          .join(
            " "
          )
      }
    >
      {children}
    </span>
  );

}
