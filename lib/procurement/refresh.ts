import { createAdminClient } from "@/lib/supabase/admin";
let pending: Promise<string> | undefined;
export function refreshDemand() {
  return (pending ??= (async () => {
    const { data, error } = await createAdminClient().rpc("proc_refresh_demand");
    if (error) {
      console.warn("[PROC_REFRESH]", error.code);
      return "failed";
    }
    return String(data);
  })()
    .catch(() => "failed")
    .finally(() => {
      pending = undefined;
    }));
}
