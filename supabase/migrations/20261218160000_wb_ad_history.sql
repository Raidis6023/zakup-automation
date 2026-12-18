begin;

-- Append-only audit for WB promotion. No expiry and no client access.
create table if not exists public.wb_ad_ledger_exports (
  digest text primary key check (length(digest)=64),
  date_from date not null,
  date_to date not null check (date_to >= date_from),
  documents jsonb not null check (jsonb_typeof(documents)='array'),
  recorded_at timestamptz not null default now()
);
create table if not exists public.wb_ad_versions (
  source_table text not null,
  reason text not null,
  previous_value jsonb not null,
  saved_at timestamptz not null default now()
);
alter table public.wb_ad_ledger_exports enable row level security;
alter table public.wb_ad_versions enable row level security;
revoke all on public.wb_ad_ledger_exports, public.wb_ad_versions from public, anon, authenticated, service_role;
grant select,insert on public.wb_ad_ledger_exports, public.wb_ad_versions to service_role;

-- Consistent pre-transition copy, including partial daily checkpoints.
lock table public.wb_finance_ad_daily, public.wb_finance_ad_snapshots, public.wb_sync_state in share row exclusive mode;
do $$
begin
  if not exists(select 1 from public.wb_ad_versions where reason='baseline') then
    insert into public.wb_ad_versions(source_table,reason,previous_value)
      select 'wb_finance_ad_daily','baseline',to_jsonb(d) from public.wb_finance_ad_daily d
      union all select 'wb_finance_ad_snapshots','baseline',to_jsonb(s) from public.wb_finance_ad_snapshots s
      union all select 'wb_sync_state','baseline',to_jsonb(w) from public.wb_sync_state w
        where starts_with(w.sync_key,'wb_ad_fullstats');
  end if;
end $$;

create or replace function public.wb_ad_archive_revision() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if tg_table_name='wb_finance_ad_daily' and tg_op='UPDATE' then
    -- A zero-only placeholder cannot replace an observed SKU.
    if (old.spend>0 or old.views>0 or old.clicks>0 or old.orders>0 or old.sum_price>0)
       and new.spend=0 and new.views=0 and new.clicks=0 and new.orders=0 and new.sum_price=0 then
      return old;
    end if;
  end if;
  if tg_op='UPDATE' and
    (to_jsonb(old)-'captured_at') is not distinct from (to_jsonb(new)-'captured_at') then
    return new;
  end if;
  insert into public.wb_ad_versions(source_table,reason,previous_value)
    values (tg_table_name,tg_op,to_jsonb(old));
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.wb_ad_archive_revision() from public,anon,authenticated;
create or replace trigger wb_ad_preserve_previous before update or delete on public.wb_finance_ad_daily
  for each row execute function public.wb_ad_archive_revision();
create or replace trigger wb_ad_preserve_counts before update or delete on public.wb_finance_ad_snapshots
  for each row execute function public.wb_ad_archive_revision();

-- A multi-day response is one transaction. It may fill gaps but never
-- overwrite existing metrics. The daily verifier handles conflicting values.
create or replace function public.wb_save_ad_history(p_changes jsonb) returns timestamptz
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  item jsonb;
  stamp timestamptz := clock_timestamp();
  d date;
  progress jsonb;
begin
  if jsonb_array_length(p_changes) not between 1 and 28 then raise exception 'Invalid WB batch'; end if;
  for item in select value from jsonb_array_elements(p_changes) order by value->>'key' loop
    progress := item->'progress';
    d := (progress->>'from')::date;
    if d is null or progress->>'to' is distinct from d::text
       or item->>'key' is distinct from ('wb_ad_fullstats_scheduler_span_'||d::text||'_'||d::text)
       or jsonb_typeof(item->'rows') is distinct from 'array' then
      raise exception 'Invalid WB day';
    end if;
    update public.wb_sync_state set last_message=progress::text, updated_at=stamp,
      next_allowed_at=coalesce((progress->>'retryAt')::timestamptz,stamp)
    where sync_key=item->>'key' and stage='partial' and updated_at=(item->>'updatedAt')::timestamptz
      and not exists(select 1 from public.wb_finance_ad_snapshots where snapshot_day=d);
    if not found then raise exception 'Stale WB history checkpoint' using errcode='40001'; end if;

    insert into public.wb_finance_ad_daily(snapshot_day,campaign_id,nm_id,spend,views,clicks,orders,sum_price,payload,captured_at)
    select d,r.campaign_id,r.nm_id,r.spend,r.views,r.clicks,r.orders,r.sum_price,r.payload,stamp
      from jsonb_to_recordset(item->'rows') as r(campaign_id bigint,nm_id bigint,spend numeric,
        views bigint,clicks bigint,orders bigint,sum_price numeric,payload jsonb)
    on conflict (snapshot_day,campaign_id,nm_id) do nothing;
  end loop;
  return stamp;
end $$;
revoke all on function public.wb_save_ad_history(jsonb) from public,anon,authenticated;
grant execute on function public.wb_save_ad_history(jsonb) to service_role;
commit;
