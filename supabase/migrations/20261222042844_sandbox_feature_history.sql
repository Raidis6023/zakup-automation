begin;

-- The latest event for a named version is its state. No updates or deletes.
create table public.sandbox_feature_history (
  feature text not null check (length(feature) between 1 and 100),
  revision integer not null check (revision > 0),
  stage text not null check (stage in ('verified', 'published', 'disabled')),
  actor uuid not null,
  created_at timestamptz not null default now(),
  primary key (feature, revision)
);
alter table public.sandbox_feature_history enable row level security;
revoke all on public.sandbox_feature_history from public, anon, authenticated, service_role;
grant select, insert on public.sandbox_feature_history to service_role;

create function public.sandbox_transition(p_actor uuid, p_feature text, p_revision integer, p_stage text)
returns void language plpgsql security invoker set search_path = '' as $fn$
declare current_revision integer; current_stage text;
begin
  perform 1 from public.app_user_access
    where user_id=p_actor and not is_blocked and admin_level='senior_admin' for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  select revision, stage into current_revision, current_stage from public.sandbox_feature_history
    where feature=p_feature order by revision desc limit 1;
  if p_revision is distinct from coalesce(current_revision,0) then raise exception 'stale revision'; end if;
  if not (
    (coalesce(current_stage,'draft') in ('draft','disabled') and p_stage='verified')
    or (current_stage='verified' and p_stage='published')
    or (current_stage='published' and p_stage='disabled')
  ) is true then raise exception 'invalid transition'; end if;
  -- Competing confirmations cannot advance the same revision twice.
  insert into public.sandbox_feature_history(feature,revision,stage,actor)
    values (p_feature,p_revision+1,p_stage,p_actor);
end;
$fn$;
revoke all on function public.sandbox_transition(uuid,text,integer,text) from public,anon,authenticated;
grant execute on function public.sandbox_transition(uuid,text,integer,text) to service_role;
commit;
