begin;
-- A workbook can include earlier order dates on fees. Only replace days
-- actually covered by this publication, on both sides of the replacement.
-- Preserve previously confirmed service categories omitted by a later provider workbook.
-- DO NOT mark missing sources as zero. Keep original source_report_id of carried rows.
-- For present categories, replace the day atomically and rebase line_index
-- above any retained rows. Rows from old and new reports retain provenance.
CREATE OR REPLACE FUNCTION public.finance_publish_yandex_daily(p_report_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare r record;n integer;published integer;missing_sources text[];
begin
 perform pg_advisory_xact_lock(hashtext('finance_publish_yandex_daily'));
 select id,status,date_from,date_to,line_count,order_units_complete,error into r
 from public.yandex_finance_reports where id=p_report_id;
 if not found or r.status<>'ready' or r.order_units_complete is distinct from true
 then raise exception 'Yandex source not ready';end if;
 select count(*) into n from public.yandex_finance_lines where report_id=p_report_id;
 if n<>r.line_count then raise exception 'Yandex source incomplete';end if;

 -- The provider may omit an entire expense worksheet. Never delete earlier
 -- verified entries of that category merely because the new workbook lacks it.
 missing_sources:=string_to_array(
  split_part(split_part(coalesce(r.error,''),'ЯМ не включил листы услуг: ',2),
   '. Их суммы',1),'; ');

 -- Replace a stream only on actual populated days of that stream.
 -- For days missing from a new report the preceding published history survives.
 delete from public.yandex_finance_daily_lines d
 where d.snapshot_day between r.date_from and r.date_to and d.snapshot_day in (
  select distinct substring(coalesce(nullif(l.payload->>'serviceDate',''),nullif(l.payload->>'orderDate','')) from 1 for 10)::date
  from public.yandex_finance_lines l where l.report_id=p_report_id
 )
 and not (
  (d.payload->>'sheet')=any(missing_sources)
  and not exists(
   select 1 from public.yandex_finance_lines newer
   where newer.report_id=p_report_id
     and newer.payload->>'sheet'=d.payload->>'sheet'
  )
 );
 insert into public.yandex_finance_daily_lines(snapshot_day,line_index,payload,source_report_id)
 select d.day,(coalesce((select max(kept.line_index)+1
    from public.yandex_finance_daily_lines kept where kept.snapshot_day=d.day),0)
    +row_number() over(partition by d.day order by l.line_index)-1)::integer,
   l.payload,p_report_id
 from public.yandex_finance_lines l
 cross join lateral (
  select substring(coalesce(nullif(l.payload->>'serviceDate',''),nullif(l.payload->>'orderDate','')) from 1 for 10)::date as day
 ) d
 where l.report_id=p_report_id and d.day between r.date_from and r.date_to;
 delete from public.yandex_finance_daily_orders d
 where d.snapshot_day between r.date_from and r.date_to and d.snapshot_day in (
  select distinct order_date from public.yandex_finance_order_quantities
  where report_id=p_report_id
 );
 insert into public.yandex_finance_daily_orders
 (snapshot_day,order_id,item_id,article,name,quantity,status,in_transit_quantity,realization_total_cents,source_report_id)
 select order_date,order_id,item_id,article,name,quantity,status,in_transit_quantity,realization_total_cents,p_report_id
 from public.yandex_finance_order_quantities
 where report_id=p_report_id and order_date between r.date_from and r.date_to;
 insert into public.yandex_finance_daily_snapshots
 (snapshot_day,source_report_id,line_count,order_count,captured_at)
 select d.day,p_report_id,
 (select count(*)::integer from public.yandex_finance_daily_lines where snapshot_day=d.day),
 (select count(*)::integer from public.yandex_finance_daily_orders where snapshot_day=d.day),now()
 from (
  select snapshot_day as day from public.yandex_finance_daily_lines where source_report_id=p_report_id
  union
  select snapshot_day as day from public.yandex_finance_daily_orders where source_report_id=p_report_id
 ) d
 on conflict(snapshot_day) do update set
 source_report_id=excluded.source_report_id,line_count=excluded.line_count,
 order_count=excluded.order_count,captured_at=excluded.captured_at;
 get diagnostics published=row_count;return published;
end $function$;

create table public.yandex_finance_programs(
 order_id text primary key check(order_id ~ '^[1-9][0-9]{0,15}$'),
 program text not null check(program in ('FBY','FBS','DBS','EXPRESS','LAAS')),
 confirmed_at timestamptz not null default now()
);
alter table public.yandex_finance_programs enable row level security;
revoke all on public.yandex_finance_programs from public,anon,authenticated;
grant select,insert,update on public.yandex_finance_programs to service_role;

-- Lookup is limited to order IDs found in this account's own reports.
create function public.ym_pending_programs(p_from date,p_to date,p_after text)
returns table(id text) language sql stable security invoker set search_path='' as $$
 with ids as (
  select o.order_id::text from public.yandex_finance_order_quantities o
  join public.yandex_finance_reports r on r.id=o.report_id and r.status='ready'
  where o.order_date between p_from and p_to
  union
  select d.order_id::text from public.yandex_finance_daily_orders d
  where d.snapshot_day between p_from and p_to
 )
 select i.order_id from ids i where i.order_id>p_after and i.order_id ~ '^[1-9][0-9]{0,15}$'
 and not exists(select 1 from public.yandex_finance_programs p where p.order_id=i.order_id)
 order by i.order_id limit 251
$$;
revoke all on function public.ym_pending_programs(date,date,text) from public,anon,authenticated;
grant execute on function public.ym_pending_programs(date,date,text) to service_role;

-- Rebuild only provably missing entries. Never lower expected counts or
-- replace the surviving ledger. Preserve identical repeated fees as a multiset.
create function public.ym_restore_verified_days(p_from date,p_to date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 s record; n integer; actual integer; restored integer:=0; missing date[]:='{}';
begin
 if p_to<p_from or p_to-p_from>6 then raise exception 'Expected at most one week';end if;
 perform pg_advisory_xact_lock(hashtext('finance_publish_yandex_daily'));
 for s in
  select d.snapshot_day as day,d.line_count as expected,d.source_report_id as src,
   r.line_count as original_count,r.status,r.date_from,r.date_to
  from public.yandex_finance_daily_snapshots d
  left join public.yandex_finance_reports r on r.id=d.source_report_id
  where d.snapshot_day between p_from and p_to order by d.snapshot_day
 loop
  select count(*) into actual from public.yandex_finance_daily_lines where snapshot_day=s.day;
  if actual=s.expected then continue; end if;
  if actual>s.expected or s.status is distinct from 'ready' or s.day not between s.date_from and s.date_to
   or (select count(*) from public.yandex_finance_lines where report_id=s.src)<>s.original_count
  then missing:=array_append(missing,s.day);continue;end if;
  with original as (
    select l.payload::jsonb as payload from public.yandex_finance_lines l where l.report_id=s.src
    and left(coalesce(nullif(l.payload->>'serviceDate',''),nullif(l.payload->>'orderDate','')),10)=to_char(s.day,'YYYY-MM-DD')
  ), surviving as (
    select l.payload::jsonb as payload from public.yandex_finance_daily_lines l where l.snapshot_day=s.day
  ), delta as (
    select payload from original except all select payload from surviving
  )
  insert into public.yandex_finance_daily_lines(snapshot_day,line_index,payload,source_report_id)
  select s.day, (coalesce((select max(line_index) from public.yandex_finance_daily_lines where snapshot_day=s.day),-1)
   + row_number() over(order by delta.payload))::integer,delta.payload,s.src
  from delta where (select count(*) from original)=s.expected
    and (select count(*) from delta)=s.expected-actual;
  get diagnostics n=row_count;
  if n=0 then missing:=array_append(missing,s.day);
  elsif n+actual<>s.expected then raise exception 'Failed to reconcile daily entries';
  else restored:=restored+n;end if;
 end loop;
 return jsonb_build_object('restored',restored,'unresolved',missing);
end $$;
revoke all on function public.ym_restore_verified_days(date,date) from public,anon,authenticated;
grant execute on function public.ym_restore_verified_days(date,date) to service_role;
commit;
