import "server-only";
import { createAdminClient } from "../supabase/admin";
import { features } from "./catalog";

export async function published(key: keyof typeof features) {
  try {
    const {data,error} = await createAdminClient().from("sandbox_feature_history")
      .select("stage").eq("feature",features[key].id)
      .order("revision",{ascending:false}).limit(1).maybeSingle();
    return !error && data?.stage === "published";
  } catch {
    // An unavailable registry must never turn on a preview or block the existing screen.
    return false;
  }
}
