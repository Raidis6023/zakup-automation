begin;
-- Resolve a reviewed import with historical seller aliases. Match the exact
-- order, article, units and code together. No fuzzy matching or reactivation.
do $fix$
declare
  link record;
  target uuid;
  active_count int;
  decision public.proc_assortment%rowtype;
begin
  begin
    with codes as (
      select code from public.proc_approved_imports
      union select btrim(master_code) from public.products
      union select btrim(master_code) from public.ozon_finance_costs
      union select btrim(master_code) from public.ozon_finance_sku_map where account_key='main'
      union select btrim(master_code) from public.enot_finance_links where not hidden
      union select btrim(master_code) from public.marketplace_listings where account_key='main'
      union select btrim(master_code) from public.yandex_products
    )
    select c.code,i.id,i.product_id,btrim(i.our_article_snapshot) as article,i.product_name_snapshot as title
    into strict link
    from public.ved_orders o join public.ved_order_items i on i.ved_order_id=o.id
    cross join codes c
    where o.created_by_name='Импорт внешних заказов' and o.china_archive_reason is null
      and (o.created_at at time zone 'Asia/Krasnoyarsk')::date=date '2026-10-21'
      and o.actual_arrival_date is null and o.workflow_status in ('sent_to_ved','ved_in_work','production_confirmed','in_transit')
      and i.status not in ('rejected','cancelled')
      and encode(sha256(convert_to(o.order_number||'|'||btrim(i.our_article_snapshot)||'|'||
        trim_scale(coalesce(i.order_quantity,i.quantity)::numeric)::text||'|'||c.code,'UTF8')),'hex')='c0aa83f7f874eafca0a41039f467948e275587400e72351c7fd7fc199414b06e'
      and not exists(select from public.enot_archive a where a.master_code=c.code and a.restored_at is null)
      for update of o,i;
  exception when no_data_found or too_many_rows then
    raise notice 'Reviewed import absent, archived or ambiguous';return;
  end;

  select * into decision from public.proc_assortment where master_code=link.code for update;
  if found then
    if decision.source<>'china' then return;end if;
    target:=decision.product_id;
  else
    select count(*),(array_agg(p.id))[1] into active_count,target
      from public.products p where p.is_active and btrim(p.master_code)=link.code;
    if active_count>1 then
      -- Prefer the exact dimensional offer from the verified pair.
      select count(*),(array_agg(p.id))[1] into active_count,target from public.products p
      where p.is_active and btrim(p.master_code)=link.code
        and encode(sha256(convert_to(link.code||'|'||btrim(p.offer_id),'UTF8')),'hex')='48fa73c46e9d2ed5ed206026340a8d8079ac6ede2c914a464d4ba23e862e19c6';
      if active_count<>1 then raise notice 'No unique dimensional offer';return;end if;
    elsif active_count=0 then
      if link.product_id is not null or exists(select from public.products p where btrim(p.offer_id)=link.article)
        then raise notice 'Existing link needs review';return;end if;
      insert into public.products(id,master_code,offer_id,name,is_active,supply_origin)
        values(gen_random_uuid(),link.code,link.article,coalesce(nullif(link.title,''),link.article),true,'own_import')
        returning id into target;
    end if;
    if link.product_id is not null and link.product_id<>target then return;end if;
    insert into public.proc_assortment(master_code,source,product_id) values(link.code,'china',target);
  end if;
  if not exists(select from public.proc_china_products where id=target and btrim(master_code)=link.code)
    then raise notice 'No active procurement product';return;end if;
  update public.ved_order_items set product_id=target where id=link.id and product_id is null;
  raise notice 'Verified procurement product and delivery link';
end $fix$;
commit;
