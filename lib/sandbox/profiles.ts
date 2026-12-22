import "server-only";
import type { createAdminClient } from "../supabase/admin";

export async function profileNames(db: ReturnType<typeof createAdminClient>, ids: string[]) {
  const names = new Map<string,string>();
  if (ids.length) {
    const { data } = await db.from("app_profiles").select("id,first_name,last_name").in("id", [...new Set(ids)]);
    for (const p of data ?? []) names.set(p.id, [p.first_name,p.last_name].filter(Boolean).join(" "));
  }
  return names;
}
