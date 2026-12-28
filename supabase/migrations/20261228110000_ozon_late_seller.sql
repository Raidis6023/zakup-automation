-- Only a complete replacement may become active. Retain the old rows.
create or replace function public.ozon_check_replacement()
returns trigger language plpgsql set search_path=public as $$
begin
 if tg_op='UPDATE' and new.active_run_id=old.active_run_id then return new; end if;
 if not exists (select 1 from public.ozon_finance_page_jobs j
   where j.day=new.day and j.account_key=new.account_key and j.run_id=new.active_run_id
   and j.status='running' and j.lease_until>now() for update)
 then raise exception 'Ozon: stale import'; end if;
 if (tg_op='UPDATE' and new.record_count<old.record_count) or exists (
   select 1 from public.ozon_finance_accruals a where a.day=new.day and a.account_key=new.account_key
   and a.run_id=new.active_run_id and nullif(a.raw->>'accrual_id','') is not null
   group by a.raw->>'accrual_id' having count(*)>1
 ) then raise exception 'Ozon: incomplete or duplicate accruals'; end if;
 if tg_op='UPDATE' and exists (
   select coalesce(nullif(raw->>'accrual_id',''),raw::text) from public.ozon_finance_accruals
   where run_id=old.active_run_id and account_key=old.account_key and day=old.day
   except all
   select coalesce(nullif(raw->>'accrual_id',''),raw::text) from public.ozon_finance_accruals
   where run_id=new.active_run_id and account_key=new.account_key and day=new.day
 ) then raise exception 'Ozon: previously confirmed operations missing'; end if;
 return new;
end $$;
revoke all on function public.ozon_check_replacement() from public,anon,authenticated;
create trigger ozon_check_replacement before insert or update of active_run_id on public.ozon_finance_sync_days
 for each row execute function public.ozon_check_replacement();

-- 54 is the Seller type. Description is mutable and can differ from name.
create or replace function public.ozon_cpo_days(p_from date,p_to date)
returns table(day date,billed numeric) language sql stable security invoker set search_path=public as $$
 select d.day,-sum(a.amount)
 from public.ozon_finance_sync_days d join public.ozon_finance_accruals a
 on a.account_key=d.account_key and a.run_id=d.active_run_id and a.day=d.day
 where d.account_key='main' and d.day between p_from and p_to and a.type_id='54'
 group by d.day having bool_and(a.sku is null) and sum(a.amount)<0
$$;

-- Recheck recent snapshots once per local day and unresolved CPC at most every 4 hours.
create or replace function public.ozon_late_seller_days()
returns table(day date) language sql stable security invoker set search_path=public as $$
 with clock as (select (now() at time zone 'Asia/Krasnoyarsk')::date today)
 select d.day from public.ozon_finance_sync_days d cross join clock c
 where d.account_key='main' and d.day between c.today-28 and c.today-1 and (
   (d.day between c.today-4 and c.today-2 and (d.synced_at at time zone 'Asia/Krasnoyarsk')::date<c.today)
   or (d.synced_at<now()-interval '4 hours' and (
    (exists(select 1 from public.ozon_finance_ad_sku_sync_status s where s.account_key=d.account_key
      and s.day=d.day and s.source='cpc_sku_current' and s.expense_rub>0)
     and not exists(select 1 from public.ozon_finance_accruals a where a.run_id=d.active_run_id and a.type_id='41'))
    or exists(select 1 from public.ozon_campaign_sku_history h where h.account_key=d.account_key and h.day=d.day
     and not exists(select 1 from public.ozon_finance_accruals a where a.run_id=d.active_run_id
       and a.type_id='41' and btrim(a.unit_number)=h.campaign_id))
   ))
 ) order by d.synced_at limit 4
$$;
revoke all on function public.ozon_late_seller_days() from public,anon,authenticated;
grant execute on function public.ozon_late_seller_days() to service_role;

-- Retry parsing already generated December CPO reports without creating new
-- reports or discarding any prior UUID / successful allocation.
with eligible as (
 select t.id,t.job_id,t.updated_at,to_jsonb(t) snapshot,
   substring(t.last_error from '"uuid":"([0-9a-fA-F-]{36})"') uuid
 from public.ozon_finance_ad_campaign_tasks t
 join public.ozon_finance_ad_sync_jobs j on j.id=t.job_id
 where j.account_key='main' and t.day between date '2026-12-08' and date '2026-12-23'
 and j.date_from=t.day and j.date_to=t.day and t.date_to=t.day
 and t.status='failed' and t.campaign_id='CPO_SELECTED' and t.report_uuid is null
 and t.last_error like 'PANDA_OZON_REPORT_RETRY_V1:%"reason":"CPO_INVALID_CSV"%'
 and j.status in ('failed','pending','running')
), saved as (
 insert into public.ozon_ad_replay_history(task_id,finished_at,snapshot)
 select id,updated_at,snapshot from eligible where uuid is not null
 on conflict do nothing returning task_id
), replay as (
 update public.ozon_finance_ad_campaign_tasks t set status='requested',report_uuid=e.uuid,updated_at=now()
 from eligible e join saved s on s.task_id=e.id where t.id=e.id and t.status='failed'
 and t.updated_at=e.updated_at returning t.job_id
)
update public.ozon_finance_ad_sync_jobs set status='running',last_error=null,updated_at=now()
where id in (select job_id from replay);
