import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { emptyScope, scopeFor, type Role } from "./policy";

export const workActor = cache(async () => {
  const session = await createClient();
  const { data: verified,error } = await session.auth.getClaims();
  const id=verified?.claims?.sub;
  if(error || !id) return null;
  const db=createAdminClient();
  const {data,error:failed}=await db.from("work_role_access")
    .select("system_role,category_marketplace,admin_level,is_blocked,permissions").eq("user_id",id).maybeSingle();
  if(failed || !data || data.is_blocked!==false) return null;
  return {id, db, scope:scopeFor(data)};
});
export async function workScope() { return (await workActor())?.scope ?? emptyScope; }
export async function requireRole(...roles: Role[]) {
  const actor=await workActor();
  if (!actor?.scope.role || !roles.includes(actor.scope.role)) throw new Error("Недостаточно прав для этого действия.");
  return actor;
}
