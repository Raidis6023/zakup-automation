import { level } from "@/lib/workspace/policy";
import { workScope } from "@/lib/workspace/server";
import { createClient } from "@/lib/supabase/server";

export async function readProcurementAccess() {
  const session = await createClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) return null;
  const { data, error } = await session.rpc("app_get_my_profile");
  const profile = (Array.isArray(data) ? data[0] : data) as {
    user_id?: string;
    role_name?: string;
    has_admin_access?: boolean;
    first_name?: string;
    last_name?: string;
  } | null;
  if (error || !profile || profile.user_id !== user.id) {
    return { user, canEdit: false, canCalculate:false, displayName: "" };
  }
  const displayName = [profile.first_name, profile.last_name]
    .map(value => String(value ?? "").trim()).filter(Boolean).join(" ");
  const scope=await workScope();const purchase=level(scope,"purchase");
  return { user, canEdit: scope.role==="analyst"&&purchase===3, canCalculate:scope.role==="analyst"&&purchase===3, displayName };
}
