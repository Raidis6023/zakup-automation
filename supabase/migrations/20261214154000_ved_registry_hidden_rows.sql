create table if not exists public.ved_registry_hidden_rows (
  entity text not null check (entity in ('offer_item', 'calculation')),
  subject_id uuid not null,
  hidden_by uuid not null,
  hidden_at timestamptz not null default now(),
  primary key (entity, subject_id)
);

alter table public.ved_registry_hidden_rows enable row level security;
revoke all on public.ved_registry_hidden_rows from public, anon, authenticated;
grant select, insert on public.ved_registry_hidden_rows to service_role;
