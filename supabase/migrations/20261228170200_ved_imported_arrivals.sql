begin;
-- One-time correction for the October import. No changes to stock, listings,
-- purchase eligibility or the original supplier/article snapshots.
do $repair$
declare
  pair record;
  line_id uuid;
  target uuid;
  prior uuid;
  target_code text;
begin
  for pair in select * from (values
    ('8ea85461f1515047f5c0938f39a9d4401f0d3539a3feb453416a3b02f684a0bb','27bfa70fd10c3f6efb768273515fe2bcb355ce2c6ecace9ea0cecd02b9ceef5b'),
    ('cac40485ed22fe8d1c2556140d5febdc2c4732b7939ab156ab7d8aad7a1a3f2e','b011568cbedb52fff72fa8bb1f122113f5d0897b09aec9dee4ab22be70fe5e82')
  ) as v(row_key,product_key) loop
    -- Skip installations without the imported orders. Ambiguous matches
    -- must abort the transaction instead of picking an arbitrary record.
    begin
      select i.id,i.product_id into strict line_id,prior
      from public.ved_orders o join public.ved_order_items i on i.ved_order_id=o.id
      where o.created_by_name='Импорт внешних заказов'
        and (o.created_at at time zone 'Asia/Krasnoyarsk')::date=date '2026-10-21'
        and o.china_archive_reason is null and o.actual_arrival_date is null
        and o.workflow_status in ('sent_to_ved','ved_in_work','production_confirmed','in_transit')
        and i.status not in ('rejected','cancelled')
        and encode(sha256(convert_to(o.order_number||'|'||btrim(i.our_article_snapshot)||'|'||trim_scale(coalesce(i.order_quantity,i.quantity)::numeric)::text,'UTF8')),'hex')=pair.row_key
      for update of i,o;
    exception when no_data_found then continue;
    end;
    select id,btrim(master_code) into strict target,target_code from public.products
      where encode(sha256(convert_to(btrim(master_code)||'|'||offer_id,'UTF8')),'hex')=pair.product_key
        and is_active and supply_origin='own_import' for share;
    if prior is not null and exists (
      select 1 from public.products where id=prior and nullif(btrim(master_code),'') is not null
      and btrim(master_code)<>target_code
    ) then raise exception 'Conflicting product for imported order %',line_id;
    end if;
    if prior is distinct from target then
      update public.ved_order_items set product_id=target where id=line_id;
    end if;
  end loop;
end $repair$;

-- Only these imported orders have a month-only estimate. Leave actual dates
-- and subsequent explicit estimates alone.
update public.ved_orders set expected_arrival_date=date '2027-02-28'
where created_by_name='Импорт внешних заказов'
  and (created_at at time zone 'Asia/Krasnoyarsk')::date=date '2026-10-21'
  and encode(sha256(convert_to(order_number,'UTF8')),'hex') in (
      '64c56e2f5e8bde0d6c6b71e15785cf52fba1b2d0d75af42efe1d828d376289a4',
      'e08d5bd5b126f345536a7c4e524d279f48d06980dac08493224ed958c2d79aa2',
      '5fe2d09f72aaabee2847040f3a638968ddc68a0a3ff0e847062674c2da69f648',
      '8ea553357453995e26ab156e80164faf8b40717e22c717eea277986e247b3966',
      '8965569e1760118dc04ffc2936c23d9ae0278c089ffdb7935a59325025f505da',
      '8e184aad2d057e9feb71eac989c6bb91592af21cdd7b6be5b671d022179b62f9',
      '60c35ed850641c4b75c23c940bd4c3f0e0a394b939005f0576a69dd59ef4770e')
  and china_archive_reason is null and actual_arrival_date is null
  and first_sent_to_ved_at is null and expected_arrival_date is null
  and workflow_status in ('sent_to_ved','ved_in_work','production_confirmed','in_transit');
commit;
