begin;

-- Approved purchase cost for this Yandex offer only. Leave the two
-- candidate master codes, past purchases and original order lines intact.
do $$
declare
  offer constant text := 'Смеситель 1192';
  effective constant date := date '2026-12-02';
  price constant bigint := 37821;
  prior public.yandex_finance_article_rates%rowtype;
begin
  lock table public.yandex_finance_article_rates in share row exclusive mode;
  select * into prior from public.yandex_finance_article_rates
    where article=offer and valid_from<=effective order by valid_from desc limit 1;
  if prior.cost_cents = price then return; end if;
  if prior.cost_cents is not null then
    raise exception 'Yandex offer 1192 already has a different cost on 2026-12-02';
  end if;
  if exists (select 1 from public.yandex_products
             where offer_id=offer and nullif(trim(master_code),'') is not null)
     or exists (select 1 from public.enot_finance_links
                where market='ym' and item=offer and master_code is not null) then
    raise exception 'Recheck Yandex offer 1192 master code before applying article rate';
  end if;
  if prior.valid_from = effective then
    update public.yandex_finance_article_rates
      set cost_cents=price, version=version+1, updated_at=now(), updated_by=null,
          source='approved_ym_1192'
      where article=offer and valid_from=effective and cost_cents is null;
  else
    insert into public.yandex_finance_article_rates
      (article,valid_from,cost_cents,mayak_cents,source)
    values (offer,effective,price,prior.mayak_cents,'approved_ym_1192');
  end if;
end $$;

commit;
