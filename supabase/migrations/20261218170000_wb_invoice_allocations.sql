begin;
-- Immutable versions of materialized period allocations. No changes to source journals.
create table if not exists public.wb_invoice_allocations (
  digest text primary key check(length(digest)=64),
  date_from date not null,
  date_to date not null check(date_to>=date_from),
  state text not null check(state in ('pending','provisional','confirmed')),
  booked_cents bigint not null,
  common_cents bigint not null,
  split_cents jsonb not null,
  direct_cents jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.wb_invoice_allocations enable row level security;
revoke all on public.wb_invoice_allocations from public,anon,authenticated,service_role;
grant select,insert on public.wb_invoice_allocations to service_role;
create index if not exists wb_invoice_allocation_period on public.wb_invoice_allocations(date_from,date_to,created_at);
-- Published only when all days are independently reconciled. The read side
-- always uses the live register, never sums historical allocation versions.
create or replace function public.wb_invoice_rechecks(p_from date,p_to date)
returns table(date_from date,date_to date,booked_cents bigint,common_cents bigint,direct_cents jsonb,items jsonb)
language sql stable security invoker set search_path='' as $$
  with periods as (
    select distinct on (v.date_from,v.date_to) v.*
    from public.wb_invoice_allocations v
    where v.date_from<=p_to and v.date_to>=p_from
    order by v.date_from,v.date_to,v.created_at desc,v.digest
  )
  select p.date_from,p.date_to,p.booked_cents,p.common_cents,p.direct_cents,
    (select coalesce(jsonb_agg(jsonb_build_object('nm_id',w.nm_id,'spend',w.spend) order by w.nm_id),'[]'::jsonb)
      from (select d.nm_id,sum(d.spend) spend from public.wb_finance_ad_daily d
        where d.snapshot_day between p.date_from and p.date_to and d.nm_id>0 and d.spend>0
        group by d.nm_id) w)
  from periods p
  where (select count(*) from public.wb_finance_ad_snapshots s
    where s.snapshot_day between p.date_from and p.date_to)=p.date_to-p.date_from+1
$$;
revoke all on function public.wb_invoice_rechecks(date,date) from public,anon,authenticated;
grant execute on function public.wb_invoice_rechecks(date,date) to service_role;
commit;
