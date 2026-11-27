create table public.marketplace_cover_tests (
  id uuid primary key default gen_random_uuid(),
  market text not null check (market in ('ozon', 'wildberries', 'yandex-market')),
  article text not null,
  account text not null,
  product_id text not null,
  gallery jsonb not null,
  alternate text not null,
  windows jsonb not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  stopped boolean not null default false,
  next_at timestamptz,
  lease_until timestamptz,
  attempted text check (attempted in ('A', 'B')),
  sent text not null default 'A' check (sent in ('A', 'B')),
  sent_at timestamptz,
  error text
);

alter table public.marketplace_cover_tests enable row level security;
revoke all on public.marketplace_cover_tests from anon, authenticated;
grant select, insert, update on public.marketplace_cover_tests to service_role;

create unique index marketplace_cover_tests_one_active
  on public.marketplace_cover_tests (market, account, product_id)
  where next_at is not null;
create index marketplace_cover_tests_due
  on public.marketplace_cover_tests (next_at) where next_at is not null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('marketplace-cover-tests', 'marketplace-cover-tests', true, 4194304, array['image/jpeg', 'image/png']);
