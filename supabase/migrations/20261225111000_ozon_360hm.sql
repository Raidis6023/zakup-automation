begin;
-- Preserve the original offer on sales and postings. Only repair its Ozon identity.
do $$
declare
  old_label constant text := 'арт. AVA-1945 + AVD-330HM';
  label constant text := 'арт. AVA-1945 + AVD-360HM';
  kit constant text := '0360HM';
  sku_id constant text := '6382691253';
  effective constant date := date '2026-11-01';
begin
  lock table public.ozon_finance_sku_map, public.ozon_finance_costs, public.ozon_finance_mayak in share row exclusive mode;
  if exists(select 1 from public.ozon_finance_sku_map where account_key='main' and sku=sku_id
            and (offer_id not in (old_label,label) or nullif(master_code,'') is not null and master_code<>kit))
    or exists(select 1 from public.products where offer_id in (old_label,label) and nullif(master_code,'') is not null and master_code<>kit)
    or exists(select 1 from public.marketplace_listings where account_key='main' and marketplace='ozon' and external_id in (old_label,label)
       and nullif(master_code,'') is not null and master_code<>kit)
    then raise exception 'Ozon kit conflicting mapping'; end if;
  if not exists(select 1 from public.ozon_finance_sku_map where account_key='main' and sku=sku_id and master_code=kit)
    and kit in (select master_code from public.products union select master_code from public.yandex_products
      union select master_code from public.marketplace_listings union select master_code from public.enot_finance_links
      union select master_code from public.ozon_finance_sku_map union select master_code from public.ozon_finance_costs
      union select master_code from public.ozon_finance_mayak)
    then raise exception 'ENOT 0360HM already assigned'; end if;
  insert into public.ozon_finance_sku_map(account_key,sku,offer_id,master_code)
    values('main',sku_id,label,kit)
    on conflict(account_key,sku) do update set offer_id=excluded.offer_id,master_code=excluded.master_code;
  update public.products set master_code=kit where offer_id in (old_label,label) and nullif(master_code,'') is null;
  update public.marketplace_listings set master_code=kit where account_key='main' and marketplace='ozon'
    and external_id in (old_label,label) and nullif(master_code,'') is null;
  -- 260.88 + 100.89 purchase, 4.19 + 0.88 freight. Never charge components again.
  insert into public.ozon_finance_costs(master_code,valid_from,unit_cost_rub)
    values(kit,effective,361.77) on conflict(master_code,valid_from) do nothing;
  insert into public.ozon_finance_mayak(master_code,valid_from,unit_cost_rub)
    values(kit,effective,5.07) on conflict(master_code,valid_from) do nothing;
end $$;
commit;
