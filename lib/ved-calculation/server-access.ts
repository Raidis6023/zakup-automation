import {level,scopeFor,type VedKey} from "@/lib/workspace/policy";
import { createClient as createSessionClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export class VedAccessError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "VedAccessError";
  }
}

/** Verified session and non-user-editable server-side role. */
export async function requireVedAccess(write = false, key:VedKey="registry") {
  const session = await createSessionClient();
  const { data: verified, error: authError } = await session.auth.getClaims();
  const claims = verified?.claims;
  const user = !authError && claims?.sub ? { id: claims.sub } : null;
  if (authError || !user) throw new VedAccessError(401, "Требуется вход в WorkSpace");
  const admin = createAdminClient();
  const { data: access, error } = await admin.from("work_role_access")
    .select("admin_level,system_role,is_blocked,category_marketplace,permissions")
    .eq("user_id", user.id).maybeSingle();
  if (error || !access || access.is_blocked) throw new VedAccessError(403, "Нет доступа к разделу ВЭД");
  const permission=level(scopeFor(access),key);
  const canView = permission>0;
  const canEdit=permission===2&&(key!=="registry"||scopeFor(access).role==="ved");
  if (!canView || (write && !canEdit)) {
    throw new VedAccessError(403, "Недостаточно полномочий для справочников и расчётов ВЭД");
  }
  return { user, admin, canEdit };
}
