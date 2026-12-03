import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isTemporaryAuthFailure } from "@/lib/supabase/auth-rate-limit";

type Denied = { ok: false; status: 401 | 403 | 503; error: string };
type Allowed = { ok: true; canManage: boolean };
export type OzonSupplyAccess = Allowed | Denied;

const forbidden = (): Denied => ({
  ok: false, status: 403, error: "Недостаточно полномочий для поставок Ozon",
});
const unavailable = (): Denied => ({
  ok: false, status: 503, error: "Не удалось проверить доступ к поставкам Ozon",
});

/** Verify signed session and current server-owned access on every request.
 * Never trust request-provided role, cron header or UI state.
 */
export async function getOzonSupplyAccess(): Promise<OzonSupplyAccess> {
  try {
    const session = await createClient();
    const { data: verified, error: authError } = await session.auth.getClaims();
    const userId = verified?.claims?.sub;
    if (authError && isTemporaryAuthFailure(authError)) return unavailable();
    if (authError || typeof userId !== "string" || !userId) {
      return { ok: false, status: 401, error: "Требуется авторизация" };
    }
    const { data, error } = await createAdminClient().from("app_user_access")
      .select("admin_level,system_role,category_marketplace,is_blocked,must_change_password")
      .eq("user_id", userId).maybeSingle();
    if (error) return unavailable();
    if (!data || data.is_blocked !== false || data.must_change_password !== false) return forbidden();
    if (data.admin_level === "admin" || data.admin_level === "senior_admin") {
      return { ok: true, canManage: true };
    }
    if (data.admin_level !== "none") return forbidden();
    if (data.system_role === "manager" ||
        (data.system_role === "category_manager" && data.category_marketplace === "ozon")) {
      return { ok: true, canManage: true };
    }
    // "Все КМ" is a shared task queue, not marketplace-wide permission.
    if (["analyst", "procurement", "ved"].includes(data.system_role)) {
      return { ok: true, canManage: false };
    }
    return forbidden();
  } catch {
    return unavailable();
  }
}

export function ozonSupplyDenied(access: Denied = forbidden()): Response {
  return Response.json({ ok: false, error: access.error }, {
    status: access.status,
    headers: { "Cache-Control": "no-store" },
  });
}
