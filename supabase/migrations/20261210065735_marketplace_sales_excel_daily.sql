begin;

-- Keep seller-provided totals independent of automatic records, since account,
-- warehouse and status dimensions can differ between these sources.
create table public.marketplace_sales_excel_daily (
  marketplace text not null check (marketplace in ('ozon', 'yandex_market')),
  account_name text not null check (length(btrim(account_name)) between 1 and 100),
  account_key text generated always as (lower(btrim(account_name))) stored,
  sale_day date not null,
  seller_article text not null check (length(btrim(seller_article)) between 1 and 200),
  sold_units integer not null check (sold_units >= 0),
  returned_units integer check (returned_units >= 0),
  cancelled_units integer check (cancelled_units >= 0),
  source_file text not null,
  imported_at timestamptz not null default now(),
  primary key (marketplace, account_key, sale_day, seller_article)
);

alter table public.marketplace_sales_excel_daily enable row level security;
revoke all on public.marketplace_sales_excel_daily from public, anon, authenticated;
grant select, insert, update on public.marketplace_sales_excel_daily to service_role;

commit;
