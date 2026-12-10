import "server-only";
import { createClient } from "@/lib/supabase/server";

export async function canImportSalesHistory() {
  const session = await createClient();
  const { data: { user }, error: userError } = await session.auth.getUser();
  if (userError || !user) return false;

  const { data, error } = await session.rpc("app_get_my_profile");
  const profile = Array.isArray(data) ? data[0] : data;
  return !error && profile?.has_admin_access === true;
}
