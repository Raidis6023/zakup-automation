export type Packaging = {
  units_per_carton: number | null;
  carton_length_mm: number | null;
  carton_width_mm: number | null;
  carton_height_mm: number | null;
  carton_weight_kg: number | null;
  transport_carton_volume_m3: number | null;
};

export type PackagingProduct = Packaging & {
  id: string;
  master_code: string;
  offer_id: string;
  name: string | null;
  procurement_packaging_updated_at: string | null;
};

export const packagingFields = [
  "units_per_carton", "carton_length_mm", "carton_width_mm", "carton_height_mm",
  "carton_weight_kg", "transport_carton_volume_m3",
] as const;

export const packagingColumns = packagingFields.join(",");
export const packagingProductColumns = "id,master_code,offer_id,name," + packagingColumns;
export const packagingUpdated = "procurement_packaging_updated_at";

export function cartonVolume(length: number | null, width: number | null, height: number | null) {
  return length && width && height ? length * width * height / 1_000_000_000 : null;
}

export function packagingGaps(item: Packaging) {
  return [
    ...(!item.units_per_carton || item.units_per_carton < 0 ? ["Нет вложимости"] : []),
    ...(!item.transport_carton_volume_m3 || item.transport_carton_volume_m3 < 0 ? ["Нет объёма короба"] : []),
    ...(!(Number(item.carton_weight_kg) > 0) ? ["Нет веса короба"] : []),
  ];
}
