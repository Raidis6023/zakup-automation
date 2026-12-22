begin;
create table public.unit_price_versions (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null,
 product_id uuid not null references public.unit_ved_products(id) on delete cascade,
 article text not null,
 model text not null check(model in ('ozon-fbo','ozon-fbs','wb-fbw','wb-fbs','ym-fby','ym-fbs')),
 base_revision integer not null,
 product_revision integer not null,
 source_version_id uuid not null,
 original jsonb not null,
 proposal jsonb not null,
 settings jsonb not null,
 state text not null default 'draft' check(state in ('draft','sent','accepted','returned','declined')),
 reviewer uuid,
 note text check(length(note)<=500),
 updated_at timestamptz not null default now()
);
create unique index unit_price_draft on public.unit_price_versions(owner_id,product_id,model) where state='draft';
create index unit_price_inbox on public.unit_price_versions(state,updated_at desc);
alter table public.unit_price_versions enable row level security;
revoke all on public.unit_price_versions from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.unit_price_versions to service_role;

create function public.unit_price_decision(p_actor uuid,p_id uuid,p_state text,p_note text)
returns void language plpgsql security invoker set search_path='' as $$
declare
 v public.unit_price_versions;
 item public.unit_ved_products;
 actual integer;
 role_id text;
 mp text;
begin
 select system_role,category_marketplace into role_id,mp from public.app_user_access
 where user_id=p_actor and not is_blocked for share;
 if not found then raise exception 'forbidden'; end if;
 select * into strict v from public.unit_price_versions where id=p_id for update;
 if p_state='sent' then
   if v.owner_id<>p_actor or v.state<>'draft' or
      (role_id='manager' or (role_id='category_manager' and split_part(v.model,'-',1)=
       case mp when 'ozon' then 'ozon' when 'wildberries' then 'wb' when 'yandex_market' then 'ym' end)) is not true
   then raise exception 'forbidden'; end if;
   update public.unit_price_versions set state='sent',updated_at=now() where id=v.id;
   return;
 end if;
 if role_id is distinct from 'analyst' or v.state<>'sent' or v.owner_id=p_actor
    or p_state not in ('accepted','returned','declined') then raise exception 'forbidden'; end if;
 if p_state='returned' and nullif(btrim(p_note),'') is null then raise exception 'comment required'; end if;
 if p_state='accepted' then
   select * into strict item from public.unit_ved_products where id=v.product_id for update;
   select revision into actual from public.unit_ved_settings where product_id=item.id and model=v.model for update;
   if coalesce(actual,0)<>v.base_revision or item.edit_revision<>v.product_revision
      or item.source_version_id<>v.source_version_id or v.original is distinct from
       (select result_data from public.unit_ved_calculations where product_id=v.product_id and model=v.model for update)
   then raise exception 'stale proposal'; end if;
   insert into public.unit_ved_settings(product_id,model,data,revision,updated_by)
    values(item.id,v.model,v.settings,v.base_revision+1,p_actor)
    on conflict(product_id,model) do update set data=excluded.data,revision=excluded.revision,updated_at=now(),updated_by=p_actor
     where public.unit_ved_settings.revision=v.base_revision;
   if not found then raise exception 'stale proposal'; end if;
   update public.unit_ved_calculations set result_data=v.proposal,status=v.proposal->>'status',
    missing=array(select jsonb_array_elements_text(v.proposal->'missing')),computed_at=now()
    where product_id=item.id and model=v.model;
   insert into public.unit_ved_history(product_id,model,source_type,source_version_id,settings_revision,status,result_data)
    values(item.id,v.model,item.source_type,item.source_version_id,item.edit_revision+v.base_revision,v.proposal->>'status',v.proposal)
    on conflict(product_id,model,source_type,source_version_id,settings_revision) do nothing;
 end if;
 update public.unit_price_versions set state=p_state,reviewer=p_actor,note=p_note,updated_at=now() where id=v.id;
end;
$$;
revoke all on function public.unit_price_decision(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.unit_price_decision(uuid,uuid,text,text) to service_role;
-- Shared ENOT prices use the verified actor supplied by server-side clients.
create table public.work_price_history (
 id uuid primary key default gen_random_uuid(), changed_at timestamptz not null default now(),
 actor uuid, master_code text not null, valid_from date not null, previous_price numeric, price numeric not null
);
alter table public.work_price_history enable row level security;
revoke all on public.work_price_history from public,anon,authenticated;
grant select,insert on public.work_price_history to service_role;
create function public.log_work_price() returns trigger language plpgsql security invoker set search_path='' as $$
declare uid text;
begin
 if new.unit_cost_rub is not null and (tg_op='INSERT' or old.unit_cost_rub is distinct from new.unit_cost_rub) then
   uid:=nullif(current_setting('request.headers',true),'')::jsonb->>'x-work-actor';
   insert into public.work_price_history(actor,master_code,valid_from,previous_price,price)
    values(case when uid ~ '^[0-9a-f-]{36}$' then uid::uuid end,new.master_code,new.valid_from,
      case when tg_op='UPDATE' then old.unit_cost_rub end,new.unit_cost_rub);
 end if;
 return new;
end $$;
revoke all on function public.log_work_price() from public,anon,authenticated;
create trigger work_price_log after insert or update of unit_cost_rub on public.ozon_finance_costs
 for each row execute function public.log_work_price();

-- Keep the existing validation, preview and import logic intact.
do $$
declare definition text;
begin
 definition:=pg_get_functiondef('public.enot_finance_import(uuid,jsonb,boolean)'::regprocedure);
 if position('admin_level in (''admin'',''senior_admin'')' in definition)=0 then raise exception 'Unexpected ENOT import revision'; end if;
 execute replace(definition,'admin_level in (''admin'',''senior_admin'')',
   'system_role=''category_manager'' and category_marketplace=''ozon''');
end $$;
notify pgrst,'reload schema';
commit;
