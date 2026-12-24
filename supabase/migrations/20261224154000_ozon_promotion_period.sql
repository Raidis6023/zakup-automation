-- Append-only period statements. Never substitute these for daily facts.
create table if not exists public.ozon_promotion_periods (
 id bigint generated always as identity primary key,
 account_key text not null default 'main',
 date_from date not null, date_to date not null check(date_to>=date_from),
 imported_at timestamptz not null default now(),
 rows jsonb not null check(jsonb_typeof(rows)='array' and jsonb_array_length(rows) between 1 and 10000),
 unique(account_key,date_from,date_to)
);
alter table public.ozon_promotion_periods enable row level security;
revoke all on public.ozon_promotion_periods from public,anon,authenticated;
grant select,insert on public.ozon_promotion_periods to service_role;

-- Reconcile active Seller debits with the daily campaign cache. Only work
-- queue metadata changes here. Keep all previously downloaded facts readable.
alter table public.ozon_finance_ad_sync_jobs
 add column if not exists rediscover boolean not null default false,
 add column if not exists replay_count integer not null default 0;

create or replace function public.ozon_requeue_missing_promotions(p_today date)
returns table(day date) language plpgsql security invoker set search_path=public as $$
declare gaps date[];
begin
 select array_agg(b.day) into gaps from (
   select d.day,-sum(a.amount) billed
   from public.ozon_finance_sync_days d
   join public.ozon_finance_accruals a on a.account_key=d.account_key
     and a.day=d.day and a.run_id=d.active_run_id
   where d.account_key='main' and d.day>=date '2026-11-01' and d.day<p_today
     and a.type_id='41' and a.sku is null
   group by d.day
 ) b left join (
   select x.day,round(sum(x.expense_rub),2) spent from public.ozon_finance_ad_sku_daily x
   where x.account_key='main' and x.day>=date '2026-11-01' and x.day<p_today group by x.day
 ) s using(day) where b.billed>coalesce(s.spent,0);
 if gaps is null then return; end if;
 insert into public.ozon_finance_ad_sync_jobs(account_key,date_from,date_to,status)
   select 'main',x,x,'pending' from unnest(gaps) x
   on conflict(account_key,date_from,date_to) do nothing;
 update public.ozon_finance_ad_sync_jobs j set status='pending',rediscover=true,
   replay_count=j.replay_count+1,updated_at=now(),last_error=null
 where j.account_key='main' and j.date_from=j.date_to and j.date_from=any(gaps)
   and j.status='complete' and j.replay_count<2
   and (j.replay_count=0 or j.updated_at<now()-interval '24 hours')
   and not exists(select 1 from public.ozon_finance_ad_campaign_tasks t
     where t.job_id=j.id and t.status='requested');
 return query select unnest(gaps);
end $$;
revoke all on function public.ozon_requeue_missing_promotions(date) from public,anon,authenticated;
grant execute on function public.ozon_requeue_missing_promotions(date) to service_role;

-- Preserve previous SKU observations when Ozon amends an expense.
create table if not exists public.ozon_promotion_revisions (
 previous_row jsonb not null, replaced_at timestamptz not null default now()
);
alter table public.ozon_promotion_revisions enable row level security;
revoke all on public.ozon_promotion_revisions from public,anon,authenticated;
grant insert,select on public.ozon_promotion_revisions to service_role;
create or replace function public.ozon_keep_promotion_revision()
returns trigger language plpgsql security invoker set search_path=public as $$
begin
 insert into public.ozon_promotion_revisions(previous_row) values(to_jsonb(old));
 return new;
end $$;
revoke all on function public.ozon_keep_promotion_revision() from public,anon,authenticated;
create or replace trigger keep_ozon_promotion_revision before update of expense_rub
 on public.ozon_finance_ad_sku_daily for each row
 when (old.expense_rub is distinct from new.expense_rub)
 execute function public.ozon_keep_promotion_revision();

-- Queue gaps in the audited history even if today's scheduler already finished.
select count(*) from public.ozon_requeue_missing_promotions(date '2026-12-24');
