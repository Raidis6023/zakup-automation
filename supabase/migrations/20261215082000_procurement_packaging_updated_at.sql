alter table public.products add column if not exists procurement_packaging_updated_at timestamptz;

create or replace function public.set_procurement_packaging_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(new.units_per_carton, new.transport_carton_volume_m3, new.carton_length_mm,
      new.carton_width_mm, new.carton_height_mm, new.carton_weight_kg) is not null then
      new.procurement_packaging_updated_at := clock_timestamp();
    end if;
  elsif row(new.units_per_carton, new.transport_carton_volume_m3, new.carton_length_mm,
      new.carton_width_mm, new.carton_height_mm, new.carton_weight_kg)
    is distinct from row(old.units_per_carton, old.transport_carton_volume_m3, old.carton_length_mm,
      old.carton_width_mm, old.carton_height_mm, old.carton_weight_kg) then
    new.procurement_packaging_updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;

drop trigger if exists products_procurement_packaging_updated_at on public.products;
create trigger products_procurement_packaging_updated_at
before insert or update of units_per_carton, transport_carton_volume_m3, carton_length_mm,
  carton_width_mm, carton_height_mm, carton_weight_kg on public.products
for each row execute function public.set_procurement_packaging_updated_at();
notify pgrst, 'reload schema';
