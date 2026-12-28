begin;

-- Keep the existing take_ved_order_in_work and send_ved_order_to_ved state
-- machines. Append a human-readable snapshot even if a profile later changes.
create table if not exists public.ved_order_decisions (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.ved_orders(id),
  action text not null check (action in ('take','assign','return')),
  actor_id uuid not null,
  actor_name text not null,
  previous_id uuid,
  previous_name text,
  next_id uuid,
  next_name text,
  reason text,
  positions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists ved_order_decisions_recent on public.ved_order_decisions(order_id,id desc);
alter table public.ved_order_decisions enable row level security;
revoke all on public.ved_order_decisions from public,anon,authenticated,service_role;
grant select on public.ved_order_decisions to service_role;

create or replace function public.ved_order_manager(p_id uuid)
returns text language sql stable security definer set search_path='' as $$
  select nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),'')
  from public.work_role_access a join public.app_profiles p on p.id=a.user_id
  where a.user_id=p_id and not a.is_blocked and a.system_role='ved'
    and coalesce(a.permissions->>'orders','2')='2'
$$;

create or replace function public.ved_order_taken_log()
returns trigger language plpgsql security definer set search_path='' as $$
declare employee text;
begin
  if old.workflow_status='sent_to_ved' and new.workflow_status='ved_in_work'
    and old.created_by_name is distinct from 'Импорт внешних заказов' then
    employee:=public.ved_order_manager(new.ved_responsible_user_id);
    if employee is null or new.ved_responsible_name is distinct from employee then
      raise exception 'Не удалось определить ответственного ВЭД';
    end if;
    insert into public.ved_order_decisions(order_id,action,actor_id,actor_name,previous_id,previous_name,next_id,next_name)
      values(new.id,'take',new.ved_responsible_user_id,employee,old.ved_responsible_user_id,
        old.ved_responsible_name,new.ved_responsible_user_id,employee);
  end if;
  return new;
end $$;
drop trigger if exists ved_order_taken_log on public.ved_orders;
create trigger ved_order_taken_log after update of workflow_status on public.ved_orders
for each row execute function public.ved_order_taken_log();

create or replace function public.ved_order_decide(
  p_order uuid,p_actor uuid,p_version timestamptz,p_action text,p_next uuid,
  p_items uuid[],p_reason text
) returns void language plpgsql security definer set search_path='' as $$
declare
  o public.ved_orders%rowtype;
  employee text;
  recipient text;
  selected jsonb:='[]';
  note text:=nullif(btrim(p_reason,E' \n\t\r'),'');
begin
  select * into o from public.ved_orders where id=p_order for update;
  if not found or o.china_archive_reason is not null or o.created_by_name='Импорт внешних заказов'
    or o.workflow_status is null or o.workflow_status not in ('ved_in_work','production_confirmed','in_transit')
    or p_version is null or p_version is distinct from o.updated_at then
    raise exception 'Заказ изменился или недоступен. Обновите карточку.';
  end if;
  employee:=public.ved_order_manager(p_actor);
  if employee is null then raise exception 'Недостаточно прав' using errcode='42501'; end if;
  if length(note)>1500 then raise exception 'Комментарий длиннее 1500 символов'; end if;

  if p_action='assign' then
    recipient:=public.ved_order_manager(p_next);
    if recipient is null or (o.ved_responsible_user_id=p_next and o.ved_responsible_name=recipient) then
      raise exception 'Выберите другого действующего менеджера ВЭД';
    end if;
    update public.ved_orders set ved_responsible_user_id=p_next,
      ved_responsible_name=recipient,updated_at=clock_timestamp() where id=o.id;
  elsif p_action='return' then
    if o.workflow_status<>'ved_in_work' or p_actor is distinct from o.ved_responsible_user_id then
      raise exception 'Вернуть заказ может ответственный ВЭД до запуска производства';
    end if;
    if note is null or coalesce(cardinality(p_items),0)=0 then
      raise exception 'Выберите позиции и напишите, что нужно исправить';
    end if;
    select jsonb_agg(jsonb_build_object('id',i.id,'article',i.our_article_snapshot,
              'name',i.product_name_snapshot) order by i.position_sort,i.id)
      into selected from public.ved_order_items i
      where i.ved_order_id=p_order and i.id=any(p_items)
      and coalesce(i.status,'') not in ('cancelled','rejected') and i.moq_review_status<>'rejected';
    if coalesce(jsonb_array_length(selected),0)<>cardinality(p_items) then
      raise exception 'Проверьте выбранные позиции заказа';
    end if;
    update public.ved_orders set workflow_status='returned_for_edit',updated_at=clock_timestamp() where id=o.id;
    update public.ved_order_items set characteristics_confirmed_at=null,
      characteristics_confirmed_by_user_id=null,order_terms_confirmed_at=null,
      order_terms_confirmed_by_user_id=null
      where ved_order_id=o.id and id=any(p_items);
  else
    raise exception 'Неизвестное действие';
  end if;
  insert into public.ved_order_decisions(order_id,action,actor_id,actor_name,previous_id,previous_name,
    next_id,next_name,reason,positions)
  values(o.id,p_action,p_actor,employee,o.ved_responsible_user_id,o.ved_responsible_name,
    case when p_action='assign' then p_next end,recipient,note,selected);
end $$;

-- A returned order is not a new draft. Reject edits outside the reviewed
-- selection even through the older spreadsheet and item endpoints.
create or replace function public.ved_return_scope() returns trigger
 language plpgsql security definer set search_path='' as $$
declare parent_id uuid; selected jsonb;
begin
 parent_id:=case when tg_op='INSERT' then new.ved_order_id else old.ved_order_id end;
 if exists(select from public.ved_orders where id=parent_id and workflow_status='returned_for_edit') then
   select case when action='return' then positions end into selected
     from public.ved_order_decisions where order_id=parent_id order by id desc limit 1;
   if selected is not null then
     if tg_op<>'UPDATE' then raise exception 'Состав возвращённого заказа зафиксирован'; end if;
     if new.ved_order_id is distinct from old.ved_order_id or new.id is distinct from old.id
        or (not selected @> jsonb_build_array(jsonb_build_object('id',old.id))
          and (to_jsonb(new)-array['updated_at','analyst_units','below_moq_note']) is distinct from
              (to_jsonb(old)-array['updated_at','analyst_units','below_moq_note']))
     then raise exception 'Исправлять можно только возвращённые позиции'; end if;
   end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
revoke all on function public.ved_return_scope() from public,anon,authenticated;
drop trigger if exists ved_return_scope on public.ved_order_items;
create trigger ved_return_scope before insert or update or delete on public.ved_order_items
 for each row execute function public.ved_return_scope();

revoke all on function public.ved_order_manager(uuid),public.ved_order_taken_log(),
  public.ved_order_decide(uuid,uuid,timestamptz,text,uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.ved_order_manager(uuid),
  public.ved_order_decide(uuid,uuid,timestamptz,text,uuid,uuid[],text) to service_role;
commit;
