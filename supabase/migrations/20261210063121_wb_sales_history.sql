-- Supplier Statistics events and seller Excel aggregates have different grains.
-- They can cover the same day and must never be added together.
create table public.wb_sales_event_history (
  account_key text not null,
  sale_id text not null check (sale_id ~ '^[SR]'),
  nm_id bigint not null check (nm_id > 0),
  sale_day date not null,
  last_change_at timestamptz not null,
  warehouse_type text,
  raw jsonb not null,
  primary key (account_key, sale_id)
);

create index wb_sales_event_history_day_idx
  on public.wb_sales_event_history (sale_day, account_key);

create table public.wb_sales_excel_daily (
  account_scope text not null check (account_scope in ('ip', 'iris', 'combined', 'unspecified')),
  sale_day date not null,
  seller_article text not null,
  brand text,
  buyout_units integer not null,
  buyout_payout_rub numeric(18,2) not null,
  order_units integer not null check (order_units >= 0),
  orders_net_commission_rub numeric(18,2) not null,
  source_file text not null,
  imported_at timestamptz not null default now(),
  primary key (account_scope, sale_day, seller_article)
);

alter table public.wb_sales_event_history enable row level security;
alter table public.wb_sales_excel_daily enable row level security;
revoke all on public.wb_sales_event_history, public.wb_sales_excel_daily from public, anon, authenticated;
grant select, insert, update on public.wb_sales_event_history, public.wb_sales_excel_daily to service_role;

-- A retry or overlapping page cannot replace a newer WB event with an older one.
create function public.wb_sales_keep_latest_event()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.last_change_at > new.last_change_at then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function public.wb_sales_keep_latest_event() from public, anon, authenticated;
grant execute on function public.wb_sales_keep_latest_event() to service_role;
create trigger wb_sales_keep_latest_event
before update on public.wb_sales_event_history
for each row execute function public.wb_sales_keep_latest_event();
