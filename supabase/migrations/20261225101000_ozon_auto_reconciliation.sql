-- Never replace an earlier order-promotion report. UUID replay is a no-op.
create table if not exists public.ozon_cpo_snapshots(
 account_key text not null, day date not null, report_id uuid not null,
 items jsonb not null check(jsonb_typeof(items)='array'),
 received_at timestamptz not null default now(),primary key(account_key,day,report_id)
);
alter table public.ozon_cpo_snapshots enable row level security;
revoke all on public.ozon_cpo_snapshots from public,anon,authenticated;
grant select,insert on public.ozon_cpo_snapshots to service_role;

create or replace function public.ozon_cpo_days(p_from date,p_to date)
returns table(day date,billed numeric) language sql stable security invoker set search_path=public as $$
 select d.day,-sum(a.amount)
 from public.ozon_finance_sync_days d join public.ozon_finance_accruals a
 on a.account_key=d.account_key and a.run_id=d.active_run_id and a.day=d.day
 join public.ozon_finance_types t on t.type_id=a.type_id
 where d.account_key='main' and d.day between p_from and p_to
 and lower(trim(coalesce(nullif(t.description,''),t.name))) in
 ('продвижение товара','продвижение с оплатой за заказ','оплата за заказ')
 group by d.day having bool_and(a.sku is null) and sum(a.amount)<0
$$;
create or replace function public.ozon_auto_ad_stats(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path=public as $$
 select jsonb_build_object('total',count(*),'ready',count(*) filter(where t.status='complete' and t.metrics_ready),
 'orders',coalesce((select jsonb_agg(jsonb_build_object('day',d.day,'billed',d.billed,'rows',coalesce(q.items,'[]'::jsonb)))
 from public.ozon_cpo_days(p_from,p_to) d left join lateral (
  select s.items from public.ozon_cpo_snapshots s where s.account_key='main' and s.day=d.day
  order by s.received_at desc,s.report_id desc limit 1
 ) q on true),'[]'::jsonb))
 from public.ozon_finance_ad_campaign_tasks t join public.ozon_finance_ad_sync_jobs j on j.id=t.job_id
 where j.account_key='main' and t.day<=p_to and t.date_to>=p_from
$$;
revoke all on function public.ozon_cpo_days(date,date),public.ozon_auto_ad_stats(date,date) from public,anon,authenticated;
grant execute on function public.ozon_cpo_days(date,date),public.ozon_auto_ad_stats(date,date) to service_role;

create or replace function public.ozon_requeue_missing_promotions(p_today date)
returns table(day date) language plpgsql security invoker set search_path=public as $$
#variable_conflict use_column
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
 ) s using(day) where b.billed<>coalesce(s.spent,0);

 insert into public.ozon_finance_ad_sync_jobs(account_key,date_from,date_to,status)
   select 'main',x,x,'pending' from unnest(gaps) x
   on conflict(account_key,date_from,date_to) do nothing;
 update public.ozon_finance_ad_sync_jobs j set status='pending',rediscover=true,
   replay_count=j.replay_count+1,updated_at=now(),last_error=null
 where j.account_key='main' and j.date_from=j.date_to and j.date_from=any(gaps)
   and j.status='complete'
   and (j.replay_count=0 or j.updated_at<now()-interval '48 hours' or current_setting('panda.ozon_initial_recheck',true)='yes')
   and not exists(select 1 from public.ozon_finance_ad_campaign_tasks t
     where t.job_id=j.id and t.status='requested');
 -- Dedicated asynchronous report. Do not interrupt a requested UUID or
 -- bypass discovery for a new job without campaign tasks.
 with added as (
  insert into public.ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to,status)
  select j.id,'CPO_SELECTED',j.date_from,j.date_to,'pending'
  from public.ozon_cpo_days(date '2026-11-01',p_today-1) d
  join public.ozon_finance_ad_sync_jobs j on j.account_key='main' and j.date_from=d.day and j.date_to=d.day
  where exists(select 1 from public.ozon_finance_ad_campaign_tasks t where t.job_id=j.id)
    and not exists(select 1 from public.ozon_finance_ad_campaign_tasks t where t.job_id=j.id and t.status='requested')
  on conflict(job_id,campaign_id,day) do nothing returning job_id
 )
 update public.ozon_finance_ad_sync_jobs j set status='pending',updated_at=now()
 where j.id in (select job_id from added) and j.status='complete';
 return query select unnest(gaps);
end $$;
revoke all on function public.ozon_requeue_missing_promotions(date) from public,anon,authenticated;
grant execute on function public.ozon_requeue_missing_promotions(date) to service_role;

-- One-time replay of mismatches without resetting counters or old UUIDs.
do $$
begin
 perform set_config('panda.ozon_initial_recheck','yes',true);
 perform public.ozon_requeue_missing_promotions((now() at time zone 'Asia/Krasnoyarsk')::date);
 perform set_config('panda.ozon_initial_recheck','no',true);
end $$;
