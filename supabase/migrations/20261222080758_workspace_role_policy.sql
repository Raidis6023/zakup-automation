begin;

-- Append-only changes. No row means the original, built-in role.
create table public.work_role_history (
  role_key text not null check (role_key in ('analyst','manager','category_manager','procurement','ved')),
  revision integer not null check (revision > 0),
  permissions jsonb not null check (jsonb_typeof(permissions) = 'object'),
  previous jsonb not null,
  actor uuid not null,
  changed_at timestamptz not null default now(),
  primary key (role_key, revision)
);
alter table public.work_role_history enable row level security;
revoke all on public.work_role_history from public, anon, authenticated, service_role;
grant select, insert on public.work_role_history to service_role;

-- No duplication of user assignments or administrative privileges.
create view public.work_role_access with (security_invoker=true) as
select u.user_id,u.system_role,u.category_marketplace,u.admin_level,u.is_blocked,h.permissions
from public.app_user_access u
left join lateral (
  select permissions from public.work_role_history
  where role_key=u.system_role::text order by revision desc limit 1
) h on true;
revoke all on public.work_role_access from public,anon,authenticated;
grant select on public.work_role_access to service_role;

create function public.work_role_save(p_actor uuid,p_role text,p_revision integer,p_permissions jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare
  current_version public.work_role_history;
  item record;
  max_level integer;
begin
  perform 1 from public.app_user_access
   where user_id=p_actor and admin_level='senior_admin' and is_blocked=false for share;
  if not found then raise exception 'forbidden'; end if;
  if p_role is null or p_role not in ('analyst','manager','category_manager','procurement','ved')
    or jsonb_typeof(p_permissions) is distinct from 'object'
    then raise exception 'invalid policy'; end if;

  for item in select key,value from jsonb_each(p_permissions) loop
    max_level:=case
      when item.key in ('sku','widgets') then 1
      when item.key='management' and p_role<>'category_manager' then 1
      when item.key='analytics' and p_role in ('analyst','manager','category_manager') then 1
      when item.key='purchase' then case when p_role='analyst' then 3 else 2 end
      when item.key in ('orders','documents','offers','references','registry') then case when p_role='ved' then 2 else 1 end
      when item.key ~ '^(ozon|wildberries|yandex_market)[.](sales|heatmap)$' then 1
      when item.key ~ '^(ozon|wildberries|yandex_market)[.]repricer$' and p_role='category_manager' then 1
      when item.key ~ '^(ozon|wildberries|yandex_market)[.]financier$' then case when p_role='category_manager' then 2 else 1 end
      when item.key ~ '^(ozon|wildberries|yandex_market)[.]supplies$' then case when p_role='procurement' then 2 else 1 end
      else -1 end;
    if jsonb_typeof(item.value)<>'number' or item.value::text !~ '^[0-3]$' or item.value::text::integer>max_level
      then raise exception 'invalid permission'; end if;
  end loop;
  perform pg_advisory_xact_lock(91704,hashtext(p_role));
  select * into current_version from public.work_role_history where role_key=p_role order by revision desc limit 1;
  if p_revision is distinct from coalesce(current_version.revision,0) then raise exception 'stale policy'; end if;
  if p_permissions=coalesce(current_version.permissions,'{}'::jsonb) then return p_revision; end if;
  insert into public.work_role_history(role_key,revision,permissions,previous,actor)
    values(p_role,p_revision+1,p_permissions,coalesce(current_version.permissions,'{}'::jsonb),p_actor);
  return p_revision+1;
end $$;
revoke all on function public.work_role_save(uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.work_role_save(uuid,text,integer,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
