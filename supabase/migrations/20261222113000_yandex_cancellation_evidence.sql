begin;

-- Observations, never money movements. Replaying the same response is a no-op.
-- Preserve contrary observations so the reader can flag them instead of guessing.
create table public.ym_cancellation_evidence (
 order_id text not null check (order_id ~ '^[1-9][0-9]{0,15}$'),
 campaign_id text not null check (campaign_id ~ '^[1-9][0-9]{0,15}$'),
 business_id text not null check (business_id ~ '^[1-9][0-9]{0,15}$'),
 stage text not null check (stage in ('CANCELLED_BEFORE_PROCESSING','CANCELLED_IN_PROCESSING','CANCELLED_IN_DELIVERY')),
 verified_at timestamptz not null default now(),
 primary key (order_id,business_id,campaign_id,stage)
);
alter table public.ym_cancellation_evidence enable row level security;
revoke all on public.ym_cancellation_evidence from public, anon, authenticated;
grant select,insert on public.ym_cancellation_evidence to service_role;

-- Dates are taken from published snapshots and complete reports, including
-- reports predating the introduction of daily publication.
create function public.ym_finance_history_days()
returns table(day date) language sql stable security invoker set search_path='' as $$
 select snapshot_day from public.yandex_finance_daily_snapshots
 union
 select r.date_from + g.n from public.yandex_finance_reports r
 cross join lateral generate_series(0,r.date_to-r.date_from) g(n)
 where r.status='ready' and r.order_units_complete
 order by 1 desc
$$;

create function public.ym_pending_cancellations(p_from date,p_to date,p_after text)
returns table(id text,business text) language sql stable security invoker set search_path='' as $$
 with candidates as (
   select o.order_id::text as id,r.business_id::text as business
   from public.yandex_finance_order_quantities o
   join public.yandex_finance_reports r on r.id=o.report_id and r.status='ready'
   where o.order_date between p_from and p_to and o.quantity>0
     and o.status in ('CANCELLED','CANCELLED_UNKNOWN')
   union
   select d.order_id::text,r.business_id::text
   from public.yandex_finance_daily_orders d
   left join public.yandex_finance_reports r on r.id=d.source_report_id
   where d.snapshot_day between p_from and p_to and d.quantity>0
     and d.status in ('CANCELLED','CANCELLED_UNKNOWN')
 ), cabinet as (
   select case when count(distinct business_id)=1 then min(business_id::text) end as only_id
   from public.yandex_finance_reports where status='ready'
 )
 select c.id,case when count(distinct c.business)<=1 then coalesce(min(c.business),(select only_id from cabinet)) end
 from candidates c
 where c.id>p_after and c.id ~ '^[1-9][0-9]{0,15}$'
 and not exists (select 1 from public.yandex_finance_programs p where p.order_id=c.id and p.program<>'FBS')
 and not exists (select 1 from public.ym_cancellation_evidence e where e.order_id=c.id)
 group by c.id order by c.id limit 51
$$;
revoke all on function public.ym_finance_history_days(), public.ym_pending_cancellations(date,date,text) from public,anon,authenticated;
grant execute on function public.ym_finance_history_days(), public.ym_pending_cancellations(date,date,text) to service_role;
commit;
