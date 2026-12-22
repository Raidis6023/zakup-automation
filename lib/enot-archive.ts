import type { createAdminClient } from "./supabase/admin";

export async function activeArchive(db: ReturnType<typeof createAdminClient>) {
  const { data, error } = await db.from("enot_archive")
    .select("master_code,article,title,price_source,archived_at")
    .is("restored_at", null).order("master_code");
  if (error) throw error;
  return data ?? [];
}

export async function archivedCodes(db: ReturnType<typeof createAdminClient>) {
  return new Set((await activeArchive(db)).map(row => String(row.master_code).trim()));
}

// Runs may predate archiving. Resolve against current product IDs at dispatch.
export async function archivedProductIds(get:<T>(path:string)=>Promise<T>) {
  const ids=new Set<string>();
  for(let offset=0;;offset+=500){
    const page=await get<{id:string}[]>(
      "products?select=id&enot_archive_code=not.is.null&order=id&limit=500&offset="+offset);
    for (const item of page) ids.add(item.id);
    if (page.length<500) return ids;
  }
}
