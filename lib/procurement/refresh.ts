import { createAdminClient } from "@/lib/supabase/admin";
import { refreshFbyDemand } from "./fby";
let pending: Promise<{refresh: string; fby: boolean}> | undefined;
export function refreshDemand() {
  return (pending ??= (async () => {
    let fby = false;
    try {
      fby = await refreshFbyDemand();
    } catch {
      // The SQL planner retains its operational FBY fallback.
      console.warn("[PROC_FBY] Не удалось обновить подтверждённые выкупы");
    }
    const { data, error } = await createAdminClient().rpc("proc_refresh_demand");
    if (error) {
      console.warn("[PROC_REFRESH]", error.code);
      return {refresh:"failed", fby};
    }
    return {refresh:String(data), fby};
  })()
    .catch(() => ({refresh:"failed", fby:false}))
    .finally(() => {
      pending = undefined;
    }));
}
