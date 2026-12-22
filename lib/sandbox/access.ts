import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createAdminClient } from "../supabase/admin";
import { createClient } from "../supabase/server";

// Only the authenticated actor is trusted. Simulation choices never enter this check.
export const requireSandboxAdmin = cache(async () => {
  const session = await createClient();
  const { data, error } = await session.auth.getUser();
  if (error || !data.user) redirect("/login");
  const userId = data.user.id;
  const db = createAdminClient();
  const { data: access, error: denied } = await db.from("app_user_access")
    .select("admin_level,is_blocked").eq("user_id", userId).maybeSingle();
  if (denied || !access || access.is_blocked !== false ||
      !["admin","senior_admin"].includes(access.admin_level)) redirect("/");
  return { userId, db, senior: access.admin_level === "senior_admin" };
});
