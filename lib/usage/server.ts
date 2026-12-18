import "server-only";
import { after } from "next/server";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Market } from "./catalog";

export const version = process.env.PANDA_RELEASE_SHA?.slice(0,40) || "unknown";
// Existing VED clients send a null actor. Associate the primary record only
// with a verified session. An unavailable session never invents an author.
export async function verifiedActor() {
  try {
    const client=await createClient();
    const result=await client.auth.getClaims();
    return result.error ? null : result.data?.claims?.sub ?? null;
  } catch { return null; }
}
export const production = process.env.NODE_ENV === "production" && process.env.PANDA_USAGE_DISABLED !== "1";
export async function sessionAccess() {
  const session=await createClient();
  const {data:{user},error}=await session.auth.getUser();
  if(error||!user)return null;
  const db=createAdminClient();
  const r=await db.from("app_user_access").select("system_role,admin_level,is_blocked").eq("user_id",user.id).maybeSingle();
  if (r.error||!r.data?.system_role||r.data.is_blocked!==false)return null;
  return { db, user:user.id, admin:["admin","senior_admin"].includes(r.data.admin_level) };
}

export function savedStatus(user:string, action:"flag"|"status", market:Market, failed:boolean) {
  if(!production)return;
  try {
    after(async()=>{
      try {
        await createAdminClient().rpc("panda_usage_write",{p_user:user,p_version:version,
          p_events:[{op:randomUUID(),id:"sku.status",at:new Date().toISOString(),entry:"manual",action,
            stage:failed?"error":"result",reason:failed?"data":"",market}]});
      } catch { /* Analytics must never change the outcome of a save. */ }
    });
  } catch { /* No request lifecycle in isolated tests. */ }
}
