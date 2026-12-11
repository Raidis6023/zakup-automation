begin;

create table public.sku_marketplace_statuses (
  master_code text not null,
  marketplace text not null check (marketplace in ('ozon', 'wildberries', 'yandex_market')),
  status text not null check (status in ('Активный', 'Неактивный', 'Выводится из продажи', 'В пути')),
  primary key (master_code, marketplace)
);
create table public.sku_product_flags (
  master_code text not null,
  flag text not null check (flag in ('FBS', 'Сезонный')),
  primary key (master_code, flag)
);
alter table public.sku_marketplace_statuses enable row level security;
alter table public.sku_product_flags enable row level security;
revoke all on public.sku_marketplace_statuses, public.sku_product_flags from public, anon, authenticated;
grant select, insert, update, delete on public.sku_marketplace_statuses, public.sku_product_flags to service_role;

-- Preserve the visible state before switching from the legacy global picker.
insert into public.sku_marketplace_statuses(master_code, marketplace, status)
select s.master_code, m.marketplace, s.status
from public.product_article_statuses s
cross join (values ('ozon'), ('wildberries'), ('yandex_market')) m(marketplace)
where s.status in ('Неактивный', 'Выводится из продажи', 'В пути');
insert into public.sku_product_flags(master_code, flag)
select master_code, status from public.product_article_statuses
where status in ('FBS', 'Сезонный');

create function public.sku_list_live_catalog()
returns jsonb language sql stable security invoker set search_path = ''
as $$
with products as materialized (
  select p.id, nullif(btrim(p.master_code),'') as enot, p.offer_id, p.name, p.main_photo_url,
    p.ozon_product_id, s.ozon_stock, s.main_stock, s.ox_stock
  from public.products p
  left join public.ozon_finance_stock_summary() s on s.product_id=p.id
),
shared as (
  select enot, sum(coalesce(main_stock,0)+coalesce(ox_stock,0)) as available,
    min(name) as name, min(main_photo_url) as photo
  from products where enot is not null group by enot
),
wb_latest as (
  select last_snapshot_id from public.wb_sync_state
  where sync_key='stocks' and last_success_at is not null
),
wb as (
  select s.nm_id::text as item, sum(s.stock_count) as available
  from public.wb_stock_product_snapshots s
  join wb_latest w on s.snapshot_id=w.last_snapshot_id
  group by s.nm_id
),
ym_latest as (
  select id from public.yandex_stock_sync_runs where status='success'
  order by snapshot_date desc, created_at desc limit 1
),
ym as (
  select s.offer_id as item, sum(s.available) as available
  from public.yandex_stock_snapshots s join ym_latest y on s.sync_run_id=y.id
  group by s.offer_id
),
ozon_skus as (
  select offer_id,min(sku::text) as sku from public.ozon_finance_sku_map
  where account_key='main' group by offer_id
),
listings as (
  select l.marketplace, btrim(l.external_id) as item,
    nullif(btrim(l.master_code),'') as enot, nullif(btrim(l.seller_article),'') as article
  from public.marketplace_listings l
  where l.account_key='main' and l.marketplace in ('ozon','wildberries','yandex_market')
    and coalesce(btrim(l.external_id),'') <> ''
),
ozon_cards as (
  select distinct on (p.offer_id) p.* from products p
  where coalesce(btrim(p.offer_id),'') <> ''
    and (p.ozon_product_id is not null or exists(select 1 from listings l where l.marketplace='ozon' and l.item=p.offer_id))
  order by p.offer_id, (coalesce(p.ozon_stock,0)>0) desc, p.id
),
wb_cards as (
  select item,enot,article from listings where marketplace='wildberries'
  union all
  select w.item,null,null from wb w
  where not exists(select 1 from listings l where l.marketplace='wildberries' and l.item=w.item)
),
ym_cards as (
  select p.offer_id as item, l.enot as linked_enot, p.master_code as product_enot,
    p.market_sku::text as sku, coalesce(l.article,p.offer_id) as article,
    p.raw_data->'offer'->>'name' as name
  from public.yandex_products p
  left join listings l on l.marketplace='yandex_market' and l.item=p.offer_id
  union all
  select l.item,l.enot,null,null,coalesce(l.article,l.item),null from listings l
  where l.marketplace='yandex_market'
    and not exists(select 1 from public.yandex_products p where p.offer_id=l.item)
),
cards (marketplace,item,enot,sku,article,name,photo) as (
  select 'ozon',p.offer_id,p.enot,o.sku,p.offer_id,p.name,coalesce(p.main_photo_url,s.photo)
  from ozon_cards p left join shared s on s.enot=p.enot left join ozon_skus o on o.offer_id=p.offer_id
  where coalesce(p.ozon_stock,0)>0 or coalesce(s.available,0)+coalesce(p.main_stock,0)+coalesce(p.ox_stock,0)>0
  union all
  select 'wildberries',c.item,c.enot,c.item,coalesce(c.article,c.item),s.name,s.photo
  from wb_cards c left join wb w on w.item=c.item left join shared s on s.enot=c.enot
  where coalesce(w.available,0)>0 or coalesce(s.available,0)>0
  union all
  select 'yandex_market',c.item,coalesce(c.linked_enot,c.product_enot),c.sku,c.article,coalesce(c.name,s.name),s.photo
  from ym_cards c left join ym y on y.item=c.item
  left join shared s on s.enot=coalesce(c.linked_enot,c.product_enot)
  where coalesce(y.available,0)>0 or coalesce(s.available,0)>0
),
inventory as (
  select distinct on (marketplace,item) * from cards order by marketplace,item,enot nulls last
),
available as (
  select * from inventory
  union all
  select 'warehouse',s.enot,s.enot,null,s.enot,s.name,s.photo
  from shared s where s.available>0 and not exists(select 1 from inventory i where i.enot=s.enot)
)
select coalesce(jsonb_agg(to_jsonb(a) || jsonb_build_object(
  'status',coalesce(st.status,'Активный'),
  'flags',coalesce((select jsonb_agg(f.flag order by f.flag) from public.sku_product_flags f
                    where f.master_code=a.enot),'[]'::jsonb)
) order by a.marketplace,a.item),'[]'::jsonb)
from available a
left join public.sku_marketplace_statuses st on st.master_code=a.enot and st.marketplace=a.marketplace;
$$;

create function public.sku_list_wb_finance(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path = ''
as $$
with days as (
  select snapshot_day,source_run_day,line_count
  from public.wb_finance_daily_snapshots where snapshot_day between p_from and p_to
),
lines as materialized (
  select l.snapshot_day,l.payload
  from public.wb_finance_daily_lines l join days d using (snapshot_day,source_run_day)
),
complete as (
  select d.snapshot_day from days d left join (select snapshot_day,count(*) n from lines group by 1) x using(snapshot_day)
  where d.line_count=coalesce(x.n,0)
),
sales as (
  select l.payload->>'nmId' as item,
    case lower(l.payload->>'sellerOperName') when 'продажа' then 1 else -1 end as sign,
    l.payload->>'retailAmount' as amount,l.payload->>'quantity' as quantity
  from lines l join complete c using(snapshot_day)
  where lower(l.payload->>'sellerOperName') in ('продажа','возврат')
    and lower(l.payload->>'docTypeName')=lower(l.payload->>'sellerOperName')
    and l.payload->>'nmId' ~ '^[1-9][0-9]*$'
),
totals as (
  select item,
    sum(sign*abs(case when amount ~ '^-?[0-9]+([.][0-9]+)?$' then amount::numeric else 0 end)) as revenue,
    sum(sign*greatest(case when quantity ~ '^-?[0-9]+([.][0-9]+)?$' then quantity::numeric else 0 end,0)) as purchases
  from sales group by item
)
select jsonb_build_object('covered',(select count(*) from complete),
  'rows',coalesce((select jsonb_agg(to_jsonb(totals)) from totals),'[]'::jsonb));
$$;
-- Financier toggles update only the status on their own marketplace.
create function public.sku_list_set_discontinued(p_master text,p_market text,p_discontinued boolean)
returns boolean language sql volatile security invoker set search_path = ''
as $$
with changed as (
  insert into public.sku_marketplace_statuses(master_code,marketplace,status)
  values (p_master,p_market,case when p_discontinued then 'Выводится из продажи' else 'Активный' end)
  on conflict (master_code,marketplace) do update set status=excluded.status
  where public.sku_marketplace_statuses.status in ('Активный','Выводится из продажи')
  returning true
) select exists(select 1 from changed);
$$;
revoke all on function public.sku_list_set_discontinued(text,text,boolean) from public, anon, authenticated;
grant execute on function public.sku_list_set_discontinued(text,text,boolean) to service_role;
revoke all on function public.sku_list_live_catalog(), public.sku_list_wb_finance(date,date) from public, anon, authenticated;
grant execute on function public.sku_list_live_catalog(), public.sku_list_wb_finance(date,date) to service_role;
commit;
