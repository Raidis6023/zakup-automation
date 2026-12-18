-- The site owner enables the pilot from Administration only after informing employees.
begin;
create schema if not exists panda_usage;
revoke all on schema panda_usage from public, anon, authenticated;
create table if not exists panda_usage.settings (
  singleton boolean primary key default true check(singleton),
  salt uuid not null default gen_random_uuid(), started timestamptz, stopped timestamptz,
  verified timestamptz, checked_at timestamptz, gaps text[] not null default '{}',
  version text not null default 'unknown'
);
insert into panda_usage.settings default values on conflict do nothing;
create table if not exists panda_usage.catalog (
  feature text primary key, version int not null, definition jsonb not null, since timestamptz
);
create table if not exists panda_usage.access_days (
  day date not null, actor text not null, role text not null, admin boolean not null,
  primary key(day,actor,role,admin)
);
create table if not exists panda_usage.events (
  event_id uuid primary key, occurred_at timestamptz not null, received_at timestamptz default now(),
  day date generated always as ((occurred_at at time zone 'Asia/Krasnoyarsk')::date) stored,
  feature text references panda_usage.catalog not null, action text not null, stage text not null,
  actor text, role text, mode text not null, entry text not null, market text not null default '',
  initiator text not null, operation text not null, flow text, parent text, reason text,
  duration integer, app_version text not null, metric_version integer not null,
  environment text not null default 'production',
  unique(operation,stage)
);
create index if not exists usage_by_day on panda_usage.events(day,feature);
create index if not exists usage_received on panda_usage.events(received_at);
create table if not exists panda_usage.daily (
  day date, feature text, actor text, role text, mode text, entry text, market text, action text,
  stage text, reason text, metric_version int, n int not null,
  primary key(day,feature,actor,role,mode,entry,market,action,stage,reason,metric_version)
);
create table if not exists panda_usage.history (
  month date, feature text, stage text, n bigint not null, primary key(month,feature,stage)
);
create table if not exists panda_usage.jobs (
  day date, market text, step smallint, state text not null, attempts int not null,
  primary key(day,market,step)
);
revoke all on all tables in schema panda_usage from public,anon,authenticated;
create or replace function panda_usage.token(value text) returns text
language sql stable strict set search_path='' as $$
  select encode(sha256(convert_to(salt::text||':'||value,'UTF8')),'hex') from panda_usage.settings
$$;
create or replace function panda_usage.snapshot_access() returns void language sql set search_path='' as $$
  insert into panda_usage.access_days
  select (now() at time zone 'Asia/Krasnoyarsk')::date, panda_usage.token(a.user_id::text),
    a.system_role::text, coalesce(a.admin_level in ('admin','senior_admin'),false)
  from public.app_user_access a where not a.is_blocked and a.system_role is not null
  on conflict do nothing
$$;

-- All collectors use the same immutable keys. A repeated delivery cannot increment the rollup.
create or replace function panda_usage.record_event(
  who uuid, feature_code text, op text, at_time timestamptz, verb text, outcome text,
  origin text, market_code text default '', cause text default '', elapsed int default null,
  flow_id text default null, parent_id text default null, admin_mode boolean default false,
  release text default null
) returns void language plpgsql set search_path='' as $$
declare
  cfg panda_usage.settings; person text; dept text; elevated boolean; v int;
  d date := (at_time at time zone 'Asia/Krasnoyarsk')::date;
  op_key text := panda_usage.token(feature_code||':'||op);
  work_mode text := case when admin_mode then 'admin' else 'work' end;
begin
  select * into cfg from panda_usage.settings;
  if cfg.started is null or cfg.stopped is not null or who is null or at_time is null or at_time<cfg.started then return; end if;
  select version into v from panda_usage.catalog where feature=feature_code;
  if v is null then return; end if;
  person:=panda_usage.token(who::text);
  if d=(now() at time zone 'Asia/Krasnoyarsk')::date then
    select system_role::text,coalesce(admin_level in ('admin','senior_admin'),false)
      into dept,elevated from public.app_user_access where user_id=who and not is_blocked;
  else
    select min(role),bool_and(admin) into dept,elevated from panda_usage.access_days
      where actor=person and day=d having count(*)=1;
  end if;
  if dept is null or (admin_mode and not elevated) then return; end if;
  insert into panda_usage.access_days values(d,person,dept,elevated) on conflict do nothing;
  insert into panda_usage.events(event_id,occurred_at,feature,action,stage,actor,role,mode,entry,market,initiator,
    operation,flow,parent,reason,duration,app_version,metric_version)
  values(left(panda_usage.token(op_key||':'||outcome),32)::uuid,at_time,feature_code,verb,outcome,person,dept,
    work_mode,origin,market_code,'employee',op_key,panda_usage.token(flow_id),panda_usage.token(parent_id),
    cause,elapsed,coalesce(release,cfg.version),v) on conflict do nothing;
  if not found then return; end if;
  insert into panda_usage.daily values(d,feature_code,person,dept,work_mode,origin,market_code,verb,outcome,cause,v,1)
    on conflict(day,feature,actor,role,mode,entry,market,action,stage,reason,metric_version)
    do update set n=panda_usage.daily.n+1;
end $$;

create or replace function public.panda_usage_control(p_admin uuid,p_command text,p_catalog jsonb,p_version text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.app_user_access where user_id=p_admin and not is_blocked
     and admin_level in ('admin','senior_admin')) then raise insufficient_privilege; end if;
  if p_command='start' then
    update panda_usage.settings set started=now(),stopped=null,verified=null,checked_at=null,version=p_version,
      gaps='{}' where started is null or stopped is not null;
    if not found then return; end if;
    insert into panda_usage.catalog as c(feature,version,definition,since)
      select x->>'id',(x->>'version')::integer,x,case when (x->>'pilot')::boolean then now() end
      from jsonb_array_elements(p_catalog) x on conflict(feature) do update
      set version=excluded.version, definition=excluded.definition,since=excluded.since;
    perform panda_usage.snapshot_access();
  elsif p_command='stop' then
    update panda_usage.settings set stopped=now(),verified=null where stopped is null;
  elsif p_command='verify' then
    update panda_usage.settings set verified=now() where started is not null and stopped is null
      and checked_at is not null and cardinality(gaps)=0 and exists(select from panda_usage.events where occurred_at>=started);
    if not found then raise exception 'incomplete pilot'; end if;
  else raise exception 'invalid command';
  end if;
end $$;

-- Browsers cannot call these functions directly. The Next handler checks the
-- session and accepts only finite codes, dates, UUIDs and bounded integers.
create or replace function public.panda_usage_write(p_user uuid,p_events jsonb,p_version text)
returns boolean language plpgsql security definer set search_path='' as $$
declare e jsonb; cfg panda_usage.settings;
begin
  select * into cfg from panda_usage.settings;
  if cfg.started is null or cfg.stopped is not null then return false; end if;
  if jsonb_array_length(p_events)>24 then raise exception 'batch size'; end if;
  for e in select value from jsonb_array_elements(p_events) loop
    perform panda_usage.record_event(p_user,e->>'id',p_user::text||':'||(e->>'op'),(e->>'at')::timestamptz,
      e->>'action',e->>'stage',e->>'entry',coalesce(e->>'market',''),coalesce(e->>'reason',''),
      (e->>'duration')::int,null,null,(e->>'id' like 'admin.%' or e->>'action'='admin_page'),p_version);
  end loop;
  return true;
end $$;

-- Preserve changes in eligibility without copying names or profiles. Never fail an access change.
create or replace function panda_usage.access_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not new.is_blocked and new.system_role is not null and exists(
    select from panda_usage.settings where started is not null and stopped is null) then
    insert into panda_usage.access_days values((now() at time zone 'Asia/Krasnoyarsk')::date,
      panda_usage.token(new.user_id::text),new.system_role::text,coalesce(new.admin_level in ('admin','senior_admin'),false))
      on conflict do nothing;
  end if;
  return null;
exception when others then return null;
end $$;
drop trigger if exists panda_usage_access on public.app_user_access;
create trigger panda_usage_access after insert or update of is_blocked,system_role,admin_level on public.app_user_access
  for each row execute function panda_usage.access_change();

-- workspace_task_events is a realtime invalidation feed with no actor.
-- Observe actual mutations instead, excluding automatic recurrence and poll requests.
create or replace function panda_usage.task_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare verb text; source text; uid uuid:=auth.uid(); is_admin boolean;
begin
  if uid is null or pg_trigger_depth()>1 or not exists(select from panda_usage.settings where started is not null and stopped is null) then return null; end if;
  if tg_op='INSERT' then verb:='create';
  elsif new.cancelled_at is not null and old.cancelled_at is null then verb:='cancel';
  elsif new.status is distinct from old.status then
    verb:=case new.status when 'in_progress' then 'take' when 'completed' then 'finish' end;
  end if;
  if verb is null then return null; end if;
  is_admin:=coalesce(new.created_department='admin' and uid=new.created_by or new.target_department='admin' and uid<>new.created_by,false);
  source:=case when nullif(current_setting('request.headers',true),'')::jsonb->>'referer' ~ '^https?://[^/]+/(admin)?([?#].*)?$' then 'home'
    when nullif(current_setting('request.headers',true),'')::jsonb->>'referer' ~ '^https?://[^/]+/(admin/)?tasks([?#].*)?$' then 'tasks'
    else 'link' end;
  perform panda_usage.record_event(uid,'task.manage',new.id::text||':'||verb||':'||txid_current()::text,
    now(),verb,'result',source,admin_mode=>is_admin);
  return null;
exception when others then return null;
end $$;
drop trigger if exists panda_usage_task on public.workspace_tasks;
create trigger panda_usage_task after insert or update of status,cancelled_at on public.workspace_tasks
  for each row execute function panda_usage.task_change();

-- Re-read confirmed operations by their primary identities. No app_audit_feed,
-- no pre-pilot data and no attribution of unknown authors to a human.
create or replace function panda_usage.maintain(force_scan boolean default false) returns void
language plpgsql security definer set search_path='' as $$
declare
  cfg panda_usage.settings; r record; issues text[]:='{}'; lower_bound timestamptz;
  local_day date:=(now() at time zone 'Asia/Krasnoyarsk')::date;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('panda_usage.maintain',0)) then return; end if;
  select * into cfg from panda_usage.settings;
  if not force_scan and cfg.checked_at>now()-interval '1 hour' then return; end if;
  delete from panda_usage.events where day<local_day-89;
  insert into panda_usage.history as h
    select date_trunc('month',day)::date,feature,stage,sum(n) from panda_usage.daily
    where day<local_day-interval '13 months' group by 1,2,3
    on conflict(month,feature,stage) do update set n=h.n+excluded.n;
  delete from panda_usage.daily where day<local_day-interval '13 months';
  delete from panda_usage.access_days where day<local_day-interval '13 months';
  delete from panda_usage.jobs where day<local_day-interval '13 months';
  if cfg.started is null or cfg.stopped is not null then
    update panda_usage.settings set checked_at=now() where started is not null;
    return;
  end if;
  perform panda_usage.snapshot_access();
  lower_bound:=greatest(cfg.started,(local_day-89)::timestamp at time zone 'Asia/Krasnoyarsk',
    case when cardinality(cfg.gaps)>0 then cfg.started else coalesce(cfg.checked_at-interval '2 days',cfg.started) end);
  begin
    for r in select c.id,c.calculated_at,c.actor_id,
      (select bool_or(greatest((to_jsonb(i)->>'container_final_units')::numeric,
         (to_jsonb(i)->>'truck_final_units')::numeric)>0)
       from public.china_calculation_items i where i.calculation_run_id=c.id) as needed
      from public.china_calculation_runs c where c.actor_id is not null and c.calculated_at>=lower_bound loop
      perform panda_usage.record_event(r.actor_id,'proc.demand',r.id::text,r.calculated_at,'calculate','result',
        'manual',cause=>case when r.needed then 'needed' when not r.needed then 'no_need' else 'unknown' end,
        flow_id=>'run:'||r.id::text);
    end loop;
  exception when others then issues:=array_append(issues,'proc.demand'); end;
  begin
    for r in select id,created_by_user_id,created_at,calculation_run_id from public.ved_orders
        where created_at>=lower_bound and created_by_user_id is not null and
        (preparation_department='procurement' or china_plan_vehicle is not null) loop
      perform panda_usage.record_event(r.created_by_user_id,'proc.draft',r.id::text,r.created_at,'create','result',
        case when r.calculation_run_id is null then 'manual' else 'calculation' end,
        flow_id=>'order:'||r.id::text,parent_id=>'run:'||r.calculation_run_id::text);
    end loop;
  exception when others then issues:=array_append(issues,'proc.draft'); end;
  begin
    for r in select ved_order_id,actor_user_id,event_type,created_at from public.ved_order_audit_log
        where created_at>=lower_bound and actor_user_id is not null and
        event_type in ('order_sent_to_ved','ved_order_taken_in_work') order by created_at loop
      perform panda_usage.record_event(r.actor_user_id,
        case when r.event_type='order_sent_to_ved' then 'proc.handoff' else 'ved.accept' end,
        r.ved_order_id::text,r.created_at,case when r.event_type='order_sent_to_ved' then 'submit' else 'accept' end,
        'result','manual',flow_id=>'order:'||r.ved_order_id::text);
    end loop;
  exception when others then issues:=issues||array['proc.handoff','ved.accept']; end;
  begin
    -- One command may queue multiple routes in the same atomic insertion.
    for r in select actor_id,created_at,details->>'command' as cmd from public.app_audit_events
      where created_at>=lower_bound and actor_id is not null and module='system'
        and details->>'requested_via'='scheduler_panel'
        and details->>'command' in ('start_all','start_market','start_stage','retry','retry_failed','pause','resume')
      group by actor_id,created_at,details->>'command' loop
      perform panda_usage.record_event(r.actor_id,'admin.scheduler',
        r.actor_id::text||':'||extract(epoch from r.created_at)::text||':'||r.cmd,
        r.created_at,r.cmd,'result','manual',admin_mode=>true);
    end loop;
  exception when others then issues:=array_append(issues,'admin.scheduler'); end;
  update panda_usage.settings set checked_at=now(),gaps=issues;
end $$;

create or replace function public.panda_usage_status() returns boolean
language plpgsql security definer set search_path='' as $$
declare cfg panda_usage.settings;
begin
  select * into cfg from panda_usage.settings;
  if cfg.started is null then return false; end if;
  if cfg.checked_at is null or cfg.checked_at<now()-interval '1 hour' then perform panda_usage.maintain(); end if;
  return cfg.stopped is null;
end $$;

-- One row per logical scheduled stage. Multiple polls only update evidence.
create or replace function public.panda_usage_jobs(p_steps jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
  insert into panda_usage.jobs as j(day,market,step,state,attempts)
    select (x->>'day')::date,x->>'market',(x->>'step')::smallint,x->>'state',(x->>'attempts')::integer
    from jsonb_array_elements(p_steps) x,panda_usage.settings s
    where s.stopped is null and (x->>'at')::timestamptz>=s.started
    on conflict(day,market,step) do update set state=excluded.state,attempts=greatest(j.attempts,excluded.attempts)
    where excluded.attempts>=j.attempts;
end $$;

-- Server-side input to aggregation only. Never return this RPC response to the browser.
create or replace function public.panda_usage_read(p_admin uuid,p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  today date:=(now() at time zone 'Asia/Krasnoyarsk')::date;
  cfg panda_usage.settings;
begin
  if not exists(select from public.app_user_access where user_id=p_admin and not is_blocked
    and admin_level in ('admin','senior_admin')) then raise insufficient_privilege; end if;
  if p_to<p_from or p_from<today-interval '13 months' or p_to>today then raise exception 'invalid period'; end if;
  perform panda_usage.maintain(true);
  select * into cfg from panda_usage.settings;
  return jsonb_build_object(
    'start', (cfg.started at time zone 'Asia/Krasnoyarsk')::date, 'enabled', cfg.started is not null and cfg.stopped is null,
    'checked',cfg.checked_at,'verified',cfg.verified is not null,'gaps',cfg.gaps,
    'last',(select max(received_at) from panda_usage.events where occurred_at>=cfg.started),
    'access',coalesce((select jsonb_agg(a) from panda_usage.access_days a where a.day between p_from and p_to),'[]'),
    'jobs',coalesce((select jsonb_agg(j) from panda_usage.jobs j where j.day between p_from and p_to),'[]'),
    'events',coalesce((select jsonb_agg(e) from (
      select day,actor,role,mode,feature,entry,market,action,stage,reason,duration,operation,flow,parent,
        (extract(epoch from occurred_at)*1000)::bigint as ts,1 as n
        from panda_usage.events where day between p_from and least(today,p_to+7)
        and day>=today-89 and environment='production' and metric_version=1
      union all
      select day,actor,role,mode,feature,entry,market,action,stage,reason,null,null,null,null,null,n
        from panda_usage.daily where day between p_from and p_to and day<today-89 and metric_version=1
    ) e),'[]')
  );
end $$;

revoke all on all functions in schema panda_usage from public,anon,authenticated;
do $grants$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on p.pronamespace=n.oid
    where n.nspname='public' and p.proname in ('panda_usage_control','panda_usage_write','panda_usage_read',
      'panda_usage_status','panda_usage_jobs') loop
    execute format('revoke all on function %s from public, anon, authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.schedule('panda-usage-daily','15 17 * * *','select panda_usage.maintain(true)');
  end if;
end $grants$;
notify pgrst,'reload schema';
commit;
