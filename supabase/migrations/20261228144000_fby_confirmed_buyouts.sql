begin;
-- Store only day/article quantities from the internal FBY finance projection.
-- No seller account data, order ids, money or edits to the article catalogue.
create table if not exists public.proc_fby_daily_projection(
  from_day date primary key, revision jsonb not null, entries jsonb not null,
  calculated_at timestamptz not null default now()
);
alter table public.proc_fby_daily_projection enable row level security;
revoke all on public.proc_fby_daily_projection from public,anon,authenticated;

create or replace function public.proc_fby_state(p_start date,p_end date)
returns jsonb language sql stable security definer set search_path='' as $$
  with publications as (
    select jsonb_agg(jsonb_build_array(snapshot_day,source_report_id,captured_at,line_count,order_count)
      order by snapshot_day) rev
    from public.yandex_finance_daily_snapshots
    where snapshot_day between p_start and p_end
    having p_end-p_start=27 and count(distinct snapshot_day)=28
  )
  select jsonb_build_object('revision',p.rev,'ready',exists(
    select from public.proc_fby_daily_projection f
    where f.from_day=p_start and f.revision=p.rev and f.calculated_at>now()-interval '30 minutes'))
  from publications p
$$;

create or replace function public.proc_store_fby(p_start date,p_end date,p_revision jsonb,p_entries jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_revision is null or p_revision is distinct from (public.proc_fby_state(p_start,p_end)->'revision')
    then return false; end if;
  if jsonb_typeof(p_entries) is distinct from 'array' or exists (
    select from jsonb_to_recordset(p_entries) r(day date,enot text,article text,units integer)
    group by day,enot,article having day is null or day not between p_start and p_end
      or nullif(btrim(enot),'') is null or nullif(btrim(article),'') is null
      or count(*)<>1 or coalesce(min(units),0)<=0
  ) then raise exception 'Invalid FBY demand projection'; end if;
  insert into public.proc_fby_daily_projection(from_day,revision,entries)
    values(p_start,p_revision,p_entries)
    on conflict(from_day) do update set revision=excluded.revision,entries=excluded.entries,calculated_at=now();
  insert into public.proc_refresh_queue default values on conflict do nothing;
  return true;
end $$;

create or replace function public.proc_fby_sales(p_start date,p_end date)
returns table(enot text,day date,units bigint,cancelled bigint)
language sql stable security definer set search_path='' as $$
  with published as materialized (
    select entries from public.proc_fby_daily_projection
    where from_day=p_start and revision=(public.proc_fby_state(p_start,p_end)->'revision')
  ), operational as (
    select k.enot,s.sale_date, s.net_sales_quantity, s.cancelled_quantity
    from public.yandex_sales_daily s join public.proc_fby_keys() k on k.offer=btrim(s.shop_sku)
      and (nullif(btrim(s.master_code),'') is null or k.enot=btrim(s.master_code))
    where s.sale_date between p_start and p_end
      and s.warehouse_id in (147,172,300,301,302,304,305,308,313,314)
  ), combined as (
    select btrim(d.enot) code,d.day,d.units,0 cancels from published p
    cross join lateral jsonb_to_recordset(p.entries) d(day date,enot text,article text,units integer)
    where not exists (
      select from public.marketplace_listings l where l.account_key='main'
        and lower(l.marketplace)='yandex_market' and btrim(l.external_id)=btrim(d.article)
        and (l.china_procurement_enabled is not true or l.is_active is not true
          or nullif(btrim(l.master_code),'')<>btrim(d.enot))
    )
    union all
    select s.enot,s.sale_date,case when exists(select from published) then 0 else s.net_sales_quantity end,
      s.cancelled_quantity from operational s
  )
  select c.code,c.day,sum(c.units)::bigint,sum(c.cancels)::bigint from combined c group by 1,2
$$;
revoke all on function public.proc_fby_state(date,date),public.proc_store_fby(date,date,jsonb,jsonb),
  public.proc_fby_sales(date,date) from public,anon,authenticated;
grant execute on function public.proc_fby_state(date,date),public.proc_store_fby(date,date,jsonb,jsonb),
  public.proc_fby_sales(date,date) to service_role;

do $patch$
declare
  fn regprocedure;
  src text;
  a integer;
  b integer;
begin
  src:=replace(pg_get_functiondef('public.run_china_calculation_v9_preview()'::regprocedure),chr(13),'');
  if strpos(src,'proc_fby_sales(')=0 then
    a:=strpos(src,'    yandex_sales AS (');
    b:=strpos(src,'    own_stock AS (');
    if a=0 or b<=a or strpos(substr(src,a,b-a),'proc_fby_keys()')=0 then
      raise exception 'Unexpected FBY calculation'; end if;
    src:=left(src,a-1)||$sql$    yandex_sales AS (
        select enot as master_code,greatest(sum(units),0)::integer sales_quantity,
               coalesce(sum(cancelled),0)::integer cancelled_quantity
        from public.proc_fby_sales(v_date_from,v_date_to)
        group by enot
    ),

$sql$||substr(src,b);
    execute src;
  end if;
  foreach fn in array array['public.get_china_transport_plan_inputs(uuid)'::regprocedure,
                            'public.proc_available_plan_inputs(uuid)'::regprocedure] loop
    src:=replace(pg_get_functiondef(fn),chr(13),'');
    if strpos(src,'proc_fby_sales(')>0 then continue; end if;
    a:=strpos(src,'  SELECT l.enot, s.sale_date, s.net_sales_quantity, ''yandex_market''');
    b:=strpos(src,'  SELECT l.enot, f.day, CASE WHEN f.status=''buyout''');
    if a=0 or b<=a or strpos(substr(src,a,b-a),'proc_fby_keys()')=0 then
      raise exception 'Unexpected FBY plan %',fn; end if;
    src:=left(src,a-1)||$sql$  SELECT s.enot, s.day, s.units, 'yandex_market'
  FROM active_run r CROSS JOIN LATERAL public.proc_fby_sales(r.from_day,r.to_day) s
  UNION ALL
$sql$||substr(src,b);
    execute src;
  end loop;
end $patch$;
drop trigger if exists proc_refresh on public.yandex_finance_daily_snapshots;
create trigger proc_refresh after insert or update or delete or truncate on public.yandex_finance_daily_snapshots
for each statement execute function public.proc_mark_dirty();
insert into public.proc_refresh_queue default values on conflict do nothing;
commit;
