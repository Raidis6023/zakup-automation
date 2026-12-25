"use server";
import { requireVedAccess } from "@/lib/ved-calculation/server-access";
import { calculateVed, type VedCalculationInput } from "@/lib/ved-calculation/engine";
import { buildVedExport } from "@/lib/ved-calculation/excel-export";
export type Source = { snapshot?: string; item?: string; version?: string };
type Base = {
  id: string;
  version_no: number;
  calculation_date: string;
  article: string;
  title: string;
  input_data: VedCalculationInput;
};
const valid = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s);
async function resolve(source: Source) {
  const { admin, user } = await requireVedAccess();
  let base: Base, key: string;
  if (valid(source.snapshot)) {
    const { data, error } = await admin
      .from("ved_calculation_snapshots")
      .select("id,calculation_id,offer_item_id,version_no,calculation_date,article,title,input_data,result_data")
      .eq("id", source.snapshot)
      .maybeSingle();
    if (error || !data?.result_data) return null;
    const { calculation_id, offer_item_id, result_data, ...single } = data;
    key = offer_item_id ? "item:" + offer_item_id : "single:" + calculation_id;
    base = single as Base;
  } else if (valid(source.item) && valid(source.version)) {
    const { data, error } = await admin
      .from("ved_offer_calculation_versions")
      .select("id,version_no,calculation_date,items_data")
      .eq("id", source.version)
      .maybeSingle();
    if (error || !Array.isArray(data?.items_data)) return null;
    const row = data.items_data.find((r: { itemId: string }) => r.itemId === source.item);
    if (!row?.result || !row.input) return null;
    key = "item:" + source.item;
    base = {
      id: data.id,
      version_no: data.version_no,
      calculation_date: data.calculation_date,
      article: row.article,
      title: row.title,
      input_data: row.input,
    };
  } else return null;
  return { admin, user, base, key };
}
export async function readTrial(source: Source) {
  const a = await resolve(source);
  if (!a) return null;
  const { admin, user, base, key } = a;
  const { data, error } = await admin
    .from("ved_price_trials")
    .select("id,version_id,name,price")
    .eq("owner_id", user.id)
    .eq("product_key", key)
    .order("created_at", { ascending: false });
  if (error) throw Error("Не удалось загрузить личные сценарии");
  return { base, key, rows: (data ?? []) as { id: string; version_id: string; name: string; price: number }[] };
}
export async function trialAction(
  source: Source,
  mode: "save" | "rename" | "delete" | "export",
  name: string,
  price: number,
  id?: string,
) {
  const a = await resolve(source);
  if (!a) throw Error("Нет исходного расчёта");
  const { admin, user, base, key } = a;
  if (typeof name !== "string" || name.length > 80 || !Number.isFinite(price) || price <= 0)
    throw Error("Проверьте цену и название");
  const input = { ...base.input_data, product: { ...base.input_data.product, unitPriceCny: price } };
  const result = calculateVed(input);
  if (mode === "export") {
    const label = "Тестовый расчёт · " + (input.product.productName || base.title);
    const bytes = await buildVedExport([
      {
        ...base,
        title: label,
        input_data: { ...input, product: { ...input.product, productName: label } },
        result_data: result,
      },
    ]);
    return Buffer.from(bytes).toString("base64");
  }
  if (!name.trim() && mode !== "delete") throw Error("Укажите название");
  const table = admin.from("ved_price_trials");
  if (mode === "save") {
    const { error } = await table.insert({
      owner_id: user.id,
      product_key: key,
      version_id: base.id,
      price,
      name: name.trim(),
    });
    if (error) throw Error("Не удалось сохранить");
  } else {
    if (!valid(id) || !["rename", "delete"].includes(mode)) throw Error("Нет сценария");
    const { error } = await (mode === "rename" ? table.update({ name: name.trim() }) : table.delete())
      .eq("owner_id", user.id)
      .eq("product_key", key)
      .eq("id", id)
      .select("id")
      .single();
    if (error) throw Error("Сценарий недоступен");
  }
  return "";
}
