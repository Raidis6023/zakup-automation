import "server-only";

export type ReplenishmentRun = {
  id: string;
  created_at: string;
  status: string;
  calculation_version: string;
  sales_date_from: string;
  sales_date_to: string;
  stock_snapshot_date: string;
  total_product_cluster_pairs: number;
  pairs_with_need: number;
  total_need_units: number;
};


export function getSupabaseConfig() {

  const supabaseUrl =
    (process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL);


  const supabaseSecretKey =
    process.env
      .SUPABASE_SECRET_KEY;


  if (!supabaseUrl) {

    throw new Error(
      "Не найдена NEXT_PUBLIC_SUPABASE_URL"
    );

  }


  if (!supabaseSecretKey) {

    throw new Error(
      "Не найдена SUPABASE_SECRET_KEY"
    );

  }


  return {
    supabaseUrl,
    supabaseSecretKey,
  };

}


// ============================================================
// SUPABASE GET
// ============================================================

export async function supabaseGet<T>(
  url:
    URL
):
  Promise<T> {

  const {
    supabaseSecretKey,
  } =
    getSupabaseConfig();


  const response =
    await fetch(
      url.toString(),
      {
        method:
          "GET",

        headers: {
          apikey:
            supabaseSecretKey,

          Authorization:
            `Bearer ${supabaseSecretKey}`,

          Accept:
            "application/json",
        },

        cache:
          "no-store",
      }
    );


  const text =
    await response.text();


  if (!response.ok) {

    throw new Error(
      `Supabase GET ${response.status}: ${text}`
    );

  }


  return JSON.parse(
    text
  ) as T;

}


export async function getLatestReplenishmentRun():
  Promise<ReplenishmentRun | null> {

  const {
    supabaseUrl,
  } =
    getSupabaseConfig();


  const runUrl =
    new URL(
      `${supabaseUrl}/rest/v1/ozon_fbo_replenishment_runs`
    );


  runUrl.searchParams.set(
    "select",
    [
      "id",
      "created_at",
      "status",
      "calculation_version",
      "sales_date_from",
      "sales_date_to",
      "stock_snapshot_date",
      "total_product_cluster_pairs",
      "pairs_with_need",
      "total_need_units",
    ].join(
      ","
    )
  );


  runUrl.searchParams.set(
    "status",
    "eq.success"
  );


  runUrl.searchParams.set(
    "order",
    "created_at.desc"
  );


  runUrl.searchParams.set(
    "limit",
    "1"
  );


  const runs =
    await supabaseGet<
      ReplenishmentRun[]
    >(
      runUrl
    );


  const run =
    runs[
      0
    ]
    ??
    null;


  return run;
}
