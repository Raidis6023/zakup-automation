begin;

-- Read the active publications under ONE database snapshot. A set-returning
-- RPC can be silently capped at the REST row limit before the client sums it.
-- Return a scalar and cross-check every group against the raw signed ledger.
create or replace function public.panda_ozon_register(p_from date,p_to date,p_account text)
returns jsonb language plpgsql stable security invoker set search_path=public as $$
declare result jsonb;
begin
 if p_from is null or p_to is null or p_from>p_to or p_to-p_from>30 or p_account is distinct from 'main'
 then raise exception 'Invalid finance scope'; end if;
 with current_days as materialized (
  select day,active_run_id,record_count,synced_at from public.ozon_finance_sync_days
  where account_key=p_account and day between p_from and p_to
 ), daily as (
  select d.day,d.active_run_id,d.synced_at,d.record_count,count(a.run_id) as actual,
   coalesce(sum(a.amount),0) as amount
  from current_days d left join public.ozon_finance_accruals a
   on a.account_key=p_account and a.day=d.day and a.run_id=d.active_run_id
  group by d.day,d.active_run_id,d.synced_at,d.record_count
 ), ledger as (
  select * from public.ozon_finance_report_v3(p_from,p_to,p_account)
 ), packing_candidates as (
  select distinct a.sku,a.unit_number
  from public.ozon_finance_accruals a join current_days d on a.day=d.day and a.run_id=d.active_run_id
  where a.account_key=p_account and a.accrued_category='POSTING' and a.sku is not null and a.unit_number is not null
   and lower(a.raw #>> '{posting,delivery_schema}')='fbs'
   and jsonb_typeof(a.raw #> '{posting,products,0,commission}')='object'
   and a.raw #>> '{posting,products,0,sku}'=a.sku
 ), first_packing as (
  -- A posting may reappear in a later settlement. Charge only on the
  -- earliest confirmed posting date, independent of the requested window.
  select a.sku,a.unit_number,min(a.day) first_day,
   max(greatest(0,coalesce(nullif(a.raw #>> '{posting,products,0,quantity}','')::integer,0))) qty
  from packing_candidates c join public.ozon_finance_accruals a using(sku,unit_number)
  join public.ozon_finance_sync_days d on d.account_key=a.account_key and d.day=a.day and d.active_run_id=a.run_id
  where a.account_key=p_account and a.accrued_category='POSTING'
   and lower(a.raw #>> '{posting,delivery_schema}')='fbs'
   and jsonb_typeof(a.raw #> '{posting,products,0,commission}')='object'
   and a.raw #>> '{posting,products,0,sku}'=a.sku
   and coalesce(nullif(a.raw #>> '{posting,products,0,quantity}','')::integer,0)>0
  group by a.sku,a.unit_number
 ), packing as (
  select sku,sum(qty) units,sum(qty)*20 amount from first_packing
  where first_day between p_from and p_to group by sku
 )
 select jsonb_build_object(
  'days',coalesce((select jsonb_agg(d order by day) from daily d),'[]'),
  'ledger',coalesce((select jsonb_agg(l) from ledger l),'[]'),
  'packing',coalesce((select jsonb_agg(f) from packing f),'[]'),
  'orders',coalesce((select jsonb_agg(o) from public.ozon_finance_order_totals(p_from,p_to) o),'[]'),
  'revenue',coalesce((select jsonb_agg(r) from public.ozon_finance_sales_revenue(p_from,p_to,p_account) r),'[]'),
  'mapping',coalesce((select jsonb_agg(jsonb_build_object('sku',m.sku,'offer_id',m.offer_id,'master_code',m.master_code))
   from public.ozon_finance_sku_map m where m.account_key=p_account),'[]'),
  'items',coalesce((select jsonb_agg(i) from public.ozon_finance_itemized_per_sku(p_from,p_to,p_account) i),'[]'),
  'campaigns',coalesce((select jsonb_agg(k) from public.ozon_finance_ad_by_sku(p_from,p_to,p_account) k),'[]')
 ) into result;
 return result;
end $$;
revoke all on function public.panda_ozon_register(date,date,text) from public,anon,authenticated;
grant execute on function public.panda_ozon_register(date,date,text) to service_role;

-- Retain the previous version of any replaced nonempty storage day.
create table if not exists public.panda_storage_versions(
 snapshot_day date not null, captured_at timestamptz not null, rows jsonb not null,
 primary key(snapshot_day,captured_at)
);
alter table public.panda_storage_versions enable row level security;
revoke all on public.panda_storage_versions from public,anon,authenticated;
grant select,insert on public.panda_storage_versions to service_role;

create or replace function public.panda_publish_storage(p_id uuid,p_remote text,p_rows jsonb)
returns integer language plpgsql security invoker set search_path=public as $$
declare t public.wb_finance_storage_tasks%rowtype; n integer; stamp timestamptz:=clock_timestamp();
begin
 perform pg_advisory_xact_lock(hashtext('panda_publish_storage'));
 select * into strict t from public.wb_finance_storage_tasks where id=p_id for update;
 if p_remote is null or t.remote_task_id is distinct from p_remote then raise exception 'Stale storage task';end if;
 if t.status='complete' then return 0;end if;
 if t.status not in ('pending','generating') or p_rows is null or jsonb_typeof(p_rows)<>'array'
  or jsonb_array_length(p_rows)=0 then raise exception 'Incomplete storage response';end if;
 if exists(select from jsonb_to_recordset(p_rows) x(snapshot_day date,amount numeric,row_key text)
  where x.snapshot_day is null or x.snapshot_day not between t.date_from and t.date_to or x.row_key is null or x.amount is null)
 then raise exception 'Invalid storage records'; end if;
 if (select count(distinct x.snapshot_day) from jsonb_to_recordset(p_rows) x(snapshot_day date)) <> t.date_to-t.date_from+1
 then raise exception 'Missing storage day';end if;
 if exists(select from public.wb_finance_storage_snapshots s where s.snapshot_day between t.date_from and t.date_to
           and s.captured_at>t.updated_at and s.source_task_id is distinct from t.id)
 then raise exception 'Newer storage version exists'; end if;
 insert into public.panda_storage_versions
 select d.snapshot_day,stamp,jsonb_agg(d order by row_key) from public.wb_finance_storage_daily d
 where d.snapshot_day between t.date_from and t.date_to group by d.snapshot_day;
 delete from public.wb_finance_storage_daily where snapshot_day between t.date_from and t.date_to;
 insert into public.wb_finance_storage_daily(snapshot_day,row_key,nm_id,article,warehouse,amount,payload,captured_at)
 select x.snapshot_day,x.row_key,x.nm_id,x.article,x.warehouse,x.amount,x.payload,stamp
 from jsonb_to_recordset(p_rows) x(snapshot_day date,row_key text,nm_id bigint,article text,warehouse text,amount numeric,payload jsonb);
 get diagnostics n=row_count;
 if n<>jsonb_array_length(p_rows) then raise exception 'Incomplete storage write';end if;
 insert into public.wb_finance_storage_snapshots(snapshot_day,source_task_id,row_count,captured_at)
 select snapshot_day,t.id,count(*),stamp from public.wb_finance_storage_daily
 where snapshot_day between t.date_from and t.date_to group by snapshot_day
 on conflict(snapshot_day) do update set source_task_id=excluded.source_task_id,row_count=excluded.row_count,captured_at=stamp;
 update public.wb_finance_storage_tasks set status='complete',completed_at=stamp,updated_at=stamp,retry_at=null,last_error=null where id=t.id;
 return n;
end $$;
revoke all on function public.panda_publish_storage(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.panda_publish_storage(uuid,text,jsonb) to service_role;

-- Never switch a nonempty published day to an empty run, even via a manual retry.
create or replace function public.panda_check_seller_day() returns trigger
language plpgsql security invoker set search_path=public as $$
begin
 if tg_op='UPDATE' and old.record_count>0 and coalesce(new.record_count,0)=0 then
  raise exception 'Empty Seller response cannot replace an existing day';
 end if;
 if (select count(*) from public.ozon_finance_accruals a where a.account_key=new.account_key and a.day=new.day and a.run_id=new.active_run_id)
   is distinct from new.record_count then raise exception 'Incomplete Seller snapshot';end if;
 return new;
end $$;
revoke all on function public.panda_check_seller_day() from public,anon,authenticated;
create trigger panda_check_seller_day before insert or update of record_count,active_run_id on public.ozon_finance_sync_days
for each row execute function public.panda_check_seller_day();

-- Refresh yesterday. Queue older dates only to fill holes.
CREATE OR REPLACE FUNCTION public.ozon_finance_schedule_window(p_local_date date, p_window_days integer DEFAULT 28, p_recent_refresh_days integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
 first_day date;
 last_day date;
 day_cursor date;
 old_job public.ozon_finance_page_jobs%rowtype;
 cache_exists boolean;
 new_run boolean;
 full_reconciliation boolean;
 missing integer := 0;
 refreshed integer := 0;
 busy integer := 0;
 ret jsonb;
begin
 if current_user not in ('service_role','postgres') then
   raise exception 'Not authorized';
 end if;
 if p_window_days not in (28,31) or p_recent_refresh_days is null or p_recent_refresh_days not in (1,7) then
   raise exception 'Unsupported finance rolling window configuration';
 end if;
 if p_local_date is null or p_local_date < '2026-01-01'
    or p_local_date > (now() at time zone 'Asia/Krasnoyarsk')::date then
   raise exception 'Invalid local schedule date';
 end if;
 perform pg_advisory_xact_lock(hashtext('ozon_finance_window_main'));
 first_day:=p_local_date-p_window_days;
 last_day:=p_local_date-1;
 full_reconciliation:=false;
 insert into public.ozon_finance_schedule_runs
  (local_date,account_key,period_from,period_to,is_full_reconciliation)
 values(p_local_date,'main',first_day,last_day,full_reconciliation)
 on conflict(local_date) do nothing;
 get diagnostics new_run = row_count;
 if not new_run then
   select to_jsonb(r) into ret
    from public.ozon_finance_schedule_runs r where r.local_date=p_local_date;
   return jsonb_build_object('ok',true,'already_planned',true,'plan',ret);
 end if;
 for day_cursor in select generate_series(first_day,last_day,'1 day'::interval)::date loop
   select exists(select 1 from public.ozon_finance_sync_days s
     where s.account_key='main' and s.day=day_cursor) into cache_exists;
   select * into old_job from public.ozon_finance_page_jobs j
    where j.account_key='main' and j.day=day_cursor for update;
   if not found and (not cache_exists or day_cursor=last_day) then
      insert into public.ozon_finance_page_jobs
       (account_key,day,run_id,status,last_id,pages_completed,rows_saved,
        started_at,updated_at)
      values('main',day_cursor,gen_random_uuid(),'running','',0,0,now(),now());
      missing:=missing+1;
   elsif old_job.status='complete' and
      (not cache_exists or day_cursor=last_day) then
      update public.ozon_finance_page_jobs set
        run_id=gen_random_uuid(),status='running',last_id='',
        pages_completed=0,rows_saved=0,lease_token=null,lease_until=null,
        last_error=null,started_at=now(),completed_at=null,updated_at=now()
      where account_key='main' and day=day_cursor;
      if cache_exists then refreshed:=refreshed+1;
      else missing:=missing+1; end if;
   elsif not cache_exists then
      missing:=missing+1;
   else
      busy:=busy+1;
   end if;
 end loop;
 update public.ozon_finance_schedule_runs set
  scheduled_missing=missing,scheduled_refresh=refreshed,
  skipped_in_progress=busy
 where local_date=p_local_date;
 return jsonb_build_object('ok',true,'already_planned',false,
   'local_date',p_local_date,'from',first_day,'to',last_day,
   'missing',missing,'refresh',refreshed,'already_cached',busy,
   'weekly_full_refresh',full_reconciliation);
end $function$;

revoke all on function public.ozon_finance_schedule_window(date,integer,integer) from public,anon,authenticated;
grant execute on function public.ozon_finance_schedule_window(date,integer,integer) to service_role;

-- Restore only from orders belonging unambiguously to one business.
create or replace function public.panda_unresolved_orders(p_from date,p_to date)
returns table(id text,business text) language sql stable security invoker set search_path='' as $$
 select d.order_id::text,min(r.business_id::text)
 from public.yandex_finance_daily_orders d
 join public.yandex_finance_reports r on r.id=d.source_report_id and r.status='ready'
 where d.snapshot_day between p_from and p_to and d.quantity>0
  and d.order_id::text ~ '^[1-9][0-9]{0,15}$'
  and not exists(select 1 from public.yandex_finance_programs p where p.order_id=d.order_id::text)
 group by d.order_id having count(distinct r.business_id)=1
 order by md5(d.order_id::text||current_date::text) limit 50
$$;
revoke all on function public.panda_unresolved_orders(date,date) from public,anon,authenticated;
grant execute on function public.panda_unresolved_orders(date,date) to service_role;

-- Reuse only previously published days. Missing dates are fetched
-- independently so a hole never invalidates other dates.
create or replace function public.panda_sales_prefix(p_to date)
returns jsonb language sql stable security invoker set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'sale_date',sale_date,'product_id',product_id,'cluster_id',cluster_id,'cluster_name',cluster_name,
  'sales_quantity',sales_quantity,'cancelled_quantity',cancelled_quantity,'raw_payload',to_jsonb(d)->'raw_payload'
 ) order by sale_date,product_id,cluster_id),'[]'::jsonb)
 from public.ozon_sales_daily d where d.sale_date between p_to-26 and p_to
 and exists(select from public.ozon_sales_sync_runs r where r.status='success'
  and d.sale_date between r.date_from and r.date_to
  and r.completed_days=r.date_to::date-r.date_from::date+1);
$$;
revoke all on function public.panda_sales_prefix(date) from public,anon,authenticated;
grant execute on function public.panda_sales_prefix(date) to service_role;

-- A recovery job may reuse staging. Keep the prior published settlement,
-- reject duplicate invoice lines and roll back if even one day is missing.
create table public.panda_wb_finance_versions(
 snapshot_day date not null,captured_at timestamptz not null,rows jsonb not null,
 primary key(snapshot_day,captured_at)
);
alter table public.panda_wb_finance_versions enable row level security;
revoke all on public.panda_wb_finance_versions from public,anon,authenticated;
grant select,insert on public.panda_wb_finance_versions to service_role;
create or replace function public.finance_publish_wb_daily(p_run_day date)
returns integer language plpgsql security invoker set search_path=public as $$
declare r record; n integer; published integer;
begin
 perform pg_advisory_xact_lock(hashtext('finance_publish_wb_daily'));
 select run_day,date_from,date_to,rows_saved,status,completed_at into r
 from public.wb_finance_cache_jobs where run_day=p_run_day for update;
 if not found or r.status<>'complete' then raise exception 'WB source not complete'; end if;
 select count(*) into n from public.wb_finance_cache_lines where run_day=p_run_day;
 if n<>r.rows_saved then raise exception 'WB source incomplete'; end if;
 if n=0 or r.date_from is null or r.date_to is null or r.date_to<r.date_from
   or exists(select 1 from public.wb_finance_cache_lines where run_day=p_run_day
    and payload->>'rrdId' is not null
    group by payload->>'reportId',payload->>'rrdId' having count(*)>1)
 then raise exception 'Empty or duplicate WB settlement';end if;
 if exists(select 1 from public.wb_finance_daily_snapshots
   where snapshot_day between r.date_from and r.date_to and captured_at>r.completed_at
   and source_run_day is distinct from p_run_day)
 then raise exception 'Newer WB publication exists';end if;
 insert into public.panda_wb_finance_versions(snapshot_day,captured_at,rows)
 select d.snapshot_day,statement_timestamp(),jsonb_agg(d order by d.line_index)
 from public.wb_finance_daily_lines d where snapshot_day between r.date_from and r.date_to
 group by d.snapshot_day;
 delete from public.wb_finance_daily_lines where snapshot_day between r.date_from and r.date_to;
 insert into public.wb_finance_daily_lines(snapshot_day,line_index,payload,source_run_day)
 select d.day,(row_number() over(partition by d.day order by l.line_index)-1)::integer,l.payload,p_run_day
 from public.wb_finance_cache_lines l
 cross join lateral (select substring(coalesce(nullif(l.payload->>'rrDate',''),nullif(l.payload->>'rrdDt',''),nullif(l.payload->>'rrdDate',''),nullif(l.payload->>'saleDt','')) from 1 for 10)::date as day) d
 where l.run_day=p_run_day and d.day between r.date_from and r.date_to;
 get diagnostics published=row_count;
 if published<>n or (select count(distinct snapshot_day) from public.wb_finance_daily_lines
     where snapshot_day between r.date_from and r.date_to)<>r.date_to-r.date_from+1
 then raise exception 'Incomplete WB publication';end if;
 insert into public.wb_finance_daily_snapshots(snapshot_day,source_run_day,line_count,captured_at)
 select d.day,p_run_day,(select count(*)::integer from public.wb_finance_daily_lines where snapshot_day=d.day),now()
 from generate_series(r.date_from,r.date_to,interval '1 day') d(day)
 on conflict(snapshot_day) do update set source_run_day=excluded.source_run_day,line_count=excluded.line_count,captured_at=excluded.captured_at;
 get diagnostics published=row_count;
 return published;
end $$;
revoke all on function public.finance_publish_wb_daily(date) from public,anon,authenticated;
grant execute on function public.finance_publish_wb_daily(date) to service_role;

commit;
