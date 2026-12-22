"use server";

import { requireSandboxAdmin } from "@/lib/sandbox/access";

// Single web process. Hold only the latest ping for five minutes, never message text or files.
const pending = new Map<string, number>();
const lifetime = 300_000;

export async function testPing(recipient?: string) {
  const { userId, db } = await requireSandboxAdmin();
  const now = Date.now();
  for (const [id,time] of pending) if (time <= now-lifetime) pending.delete(id);
  if (recipient === undefined) {
    const time = pending.get(userId);
    pending.delete(userId);
    return time ?? 0;
  }
  if (typeof recipient !== "string" || !/^[a-f0-9-]{36}$/i.test(recipient)) return 0;
  const { data,error } = await db.from("app_user_access").select("user_id")
    .eq("user_id",recipient).eq("is_blocked",false).in("admin_level",["admin","senior_admin"]).maybeSingle();
  if (error || !data || data.user_id !== recipient) return 0;
  pending.set(recipient,now);
  return now;
}
