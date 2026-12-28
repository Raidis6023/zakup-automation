begin;
alter table public.ved_orders add column if not exists ved_route jsonb not null default '{}'::jsonb,
 add column if not exists ved_copy_of uuid references public.ved_orders(id);
create unique index if not exists ved_one_copy on public.ved_orders(ved_copy_of) where ved_copy_of is not null and workflow_status='draft';
create table if not exists public.ved_route_history(
 id bigint generated always as identity primary key, order_id uuid not null references public.ved_orders(id),
 actor uuid, employee text, action text not null, note text, happened_at timestamptz not null default clock_timestamp()
);
create index if not exists ved_route_history_order on public.ved_route_history(order_id,id);
alter table public.ved_route_history enable row level security;
revoke all on public.ved_route_history from public,anon,authenticated;
grant select on public.ved_route_history to service_role;

-- The planner still targets 20 t. Explicitly packed containers may use the remaining 2 t.
create or replace function public.check_china_payload(p_order_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare kg numeric; missing int; cap numeric; vol numeric; lim int;
begin
 select case coalesce(china_plan_vehicle,transport_variant,transport_mode,calculation_scenario)
   when 'container' then 68 when 'truck_90' then 90 when 'truck_100' then 100
   else case when transport_mode='container' then 68 else selected_capacity_m3 end end
 into cap from public.ved_orders where id=p_order_id;
 lim:=case when cap=68 then 22000 else 20000 end;
 select sum(i.cartons::numeric*i.carton_weight_kg_snapshot),sum(i.cartons::numeric*i.carton_volume_m3_snapshot),
  count(*) filter(where coalesce(i.cartons,0)<=0 or coalesce(i.carton_weight_kg_snapshot,0)<=0 or coalesce(i.carton_volume_m3_snapshot,0)<=0)
 into kg,vol,missing from public.ved_order_items i where i.ved_order_id=p_order_id
   and coalesce(i.status,'') not in ('rejected','cancelled') and (coalesce(i.order_quantity,i.quantity,0)>0 or coalesce(i.cartons,0)>0);
 if missing>0 or kg is null then raise exception 'Заполните вес, объём и количество коробов для всех позиций';end if;
 if kg>lim then raise exception 'Вес груза % кг превышает % кг',kg,lim;end if;
 if cap is null or vol>cap then raise exception 'Проверьте объём и вместимость транспорта';end if;
end $$;

-- Existing production and transit RPCs write their own ETA. Only an explicit forecast overrides procurement.
create or replace function public.ved_route_transition() returns trigger language plpgsql security definer set search_path='' as $$
declare r jsonb:=new.ved_route; actor uuid; action_name text; imported boolean:=new.created_by_name is not distinct from 'Импорт внешних заказов';
begin
 if old.workflow_status is not distinct from new.workflow_status then return new;end if;
 if imported and ((old.workflow_status='in_transit' and new.workflow_status<>'arrived')
    or (old.workflow_status='production_confirmed' and new.workflow_status<>'in_transit') or old.workflow_status='arrived')
   then raise exception 'Уже пройденный этап доставки нельзя отменить';end if;
 if old.workflow_status='cancelled' then raise exception 'Отменённый заказ доступен только для копирования';end if;
 if new.workflow_status='cancelled' and (old.workflow_status in ('production_confirmed','in_transit','arrived') or
   (old.workflow_status<>'draft' and nullif(btrim(r->>'cancelReason'),'') is null)) then raise exception 'Проверьте этап и причину отмены';end if;
 if new.workflow_status='sent_to_ved' then
   new.first_sent_to_ved_at:=coalesce(old.first_sent_to_ved_at,new.first_sent_to_ved_at,now());
   if old.workflow_status='returned_for_edit' then
     new.ved_route:=r-'negotiated'-'confirmed';
   end if;
 end if;
 if not imported and new.workflow_status='production_confirmed' then
   if nullif(btrim(r->>'consolidator'),'') is null or not (r?'confirmed') or not (r?'plannedReady')
     then raise exception 'Заполните консолидатора, согласуйте условия и укажите план готовности'; end if;
   if new.production_handoff_date is null or new.production_handoff_date>(r->>'plannedReady')::date
     or new.production_handoff_date<(r->>'confirmed')::date or nullif(btrim(new.order_number),'') is null
     then raise exception 'Проверьте номер AVD и даты производства'; end if;
 elsif not imported and new.workflow_status='in_transit' then
   if not (r?'ready') or not (r?'carrier') or not (r?'vehicle') or new.transit_departure_date is null
     or new.transit_departure_date<(r->>'ready')::date then raise exception 'Проверьте готовность, дату отправки, перевозчика и номер транспорта';end if;
 elsif not imported and new.workflow_status='arrived' and
   (not (r?'released') or new.actual_arrival_date is null or new.actual_arrival_date<(r->>'released')::date)
   then raise exception 'Проверьте даты выпуска с таможни и прибытия'; end if;
 return new;
end $$;
revoke all on function public.ved_route_transition() from public,anon,authenticated;
drop trigger if exists ved_route_transition on public.ved_orders;
create trigger ved_route_transition before update of workflow_status on public.ved_orders for each row execute function public.ved_route_transition();

create or replace function public.ved_route_change(p_order uuid,p_actor uuid,p_version timestamptz,p_action text,p_data jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
 o public.ved_orders%rowtype; a public.work_role_access%rowtype; r jsonb; s text; employee text;
 item uuid:=(p_data->>'item')::uuid; day date:=nullif(p_data->>'date','')::date;
 reason text:=nullif(btrim(p_data->>'reason'),''); name text:=nullif(btrim(p_data->>'name'),'');
 vehicle text:=nullif(btrim(p_data->>'vehicle'),''); result uuid:=p_order;
 manager boolean; analyst boolean; imported boolean; owner_ok boolean; line text;
begin
 select * into strict a from public.work_role_access where user_id=p_actor and not is_blocked;
 select * into strict o from public.ved_orders where id=p_order and china_archive_reason is null for update;
 if o.updated_at is distinct from p_version then raise exception 'Заказ изменён. Обновите карточку'; end if;
 select btrim(concat_ws(' ',first_name,last_name)) into strict employee from public.app_profiles where id=p_actor;
 s:=o.workflow_status; r:=o.ved_route; imported:=o.created_by_name is not distinct from 'Импорт внешних заказов';
 manager:=public.ved_order_manager(p_actor) is not null;
 analyst:=coalesce(a.system_role='analyst' and coalesce(a.permissions->>'purchase','3')='3',false);
 owner_ok:=manager and (imported or o.ved_responsible_user_id is not distinct from p_actor);
 if length(reason)>1500 or length(name)>180 or length(vehicle)>80 then raise exception 'Сократите введённое значение';end if;
 if p_action='cancel' then
   if reason is null or not ((s in ('sent_to_ved','returned_for_edit') and analyst and o.created_by_user_id is not distinct from p_actor)
    or (s='ved_in_work' and manager)) then raise exception 'Проверьте право на отмену и причину';end if;
   update public.ved_orders set workflow_status='cancelled',ved_route=r||jsonb_build_object('cancelReason',reason),updated_at=clock_timestamp() where id=o.id;
 elsif p_action='copy' and analyst and s='cancelled' then
   result:=gen_random_uuid();
   insert into public.ved_orders(id,status,workflow_status,preparation_department,created_by_name,created_by_user_id,
     preparation_responsible_name,calculation_run_id,calculation_scenario,transport_mode,transport_variant,transport_units,
     selected_capacity_m3,new_products_volume_m3,china_plan_vehicle,draft_title,ved_copy_of)
   values(result,'draft','draft','procurement',employee,p_actor,employee,o.calculation_run_id,o.calculation_scenario,
      o.transport_mode,o.transport_variant,o.transport_units,o.selected_capacity_m3,o.new_products_volume_m3,o.china_plan_vehicle,o.draft_title,o.id);
   insert into public.ved_order_items(ved_order_id,product_id,status,item_kind,quantity,chinese_article_snapshot,our_article_snapshot,
     product_name_snapshot,photo_url,priority_group,position_sort,moq_quantity,unit_price_cny,units_per_carton_snapshot,
     carton_volume_m3_snapshot,carton_weight_kg_snapshot,cartons,order_quantity,manual_cartons_override)
   select result,product_id,'draft',item_kind,0,chinese_article_snapshot,our_article_snapshot,product_name_snapshot,photo_url,
     priority_group,position_sort,moq_quantity,unit_price_cny,units_per_carton_snapshot,carton_volume_m3_snapshot,
     carton_weight_kg_snapshot,cartons,order_quantity,manual_cartons_override from public.ved_order_items
     where ved_order_id=o.id and status not in ('cancelled','rejected') and moq_review_status is distinct from 'rejected';
   if not found then raise exception 'Нет доступных позиций для копирования';end if;
   reason:='Копия '||result;
 elsif p_action='reopen' and manager and s='arrived' and o.ved_closed_at is not null and reason is not null then
   update public.ved_orders set ved_closed_at=null,ved_closed_by=null,updated_at=clock_timestamp() where id=o.id;
 elsif p_action='purge' and a.admin_level='senior_admin' then
   if o.order_number not like 'TEST-%' or o.order_number is null or name is distinct from o.order_number or imported
     or o.first_sent_to_ved_at is not null or o.actual_arrival_date is not null or o.ved_closed_at is not null
     or s not in ('draft','cancelled','ved_in_work') or o.calculation_run_id is not null or o.ved_copy_of is not null
     or exists(select from public.ved_order_items where ved_order_id=o.id and product_id is not null)
     or exists(select from public.workspace_tasks where related_path like '%/'||o.id::text||'%')
     or exists(select from public.ved_order_audit_log where ved_order_id=o.id)
     or exists(select from public.ved_supply_events where order_id=o.id or target_id=o.id)
     or exists(select from public.ved_order_decisions where order_id=o.id)
     or exists(select from public.ved_route_history where order_id=o.id)
     then raise exception 'Удалять можно только тестовый заказ без рабочих связей';end if;
   delete from public.ved_order_items where ved_order_id=o.id;
   delete from public.ved_orders where id=o.id;
   return result;
 elsif owner_ok and o.ved_closed_at is null and s in ('ved_in_work','production_confirmed','in_transit') then
   if p_action in ('negotiated','confirmed','plannedReady','ready','customs','released','forecast') and day is null then raise exception 'Укажите дату';end if;
   if p_action in ('negotiated','confirmed','ready','customs','released') and
     (r?p_action or day>(now() at time zone 'Asia/Krasnoyarsk')::date) then raise exception 'Событие уже записано или дата ещё не наступила';end if;
   if p_action='consolidator' and s='ved_in_work' and name is not null then
     r:=jsonb_set(r,'{consolidator}',to_jsonb(name))-'negotiated'-'confirmed';reason:=name;
   elsif p_action in ('factory','exclude') and s='ved_in_work' then
     select coalesce(our_article_snapshot,product_name_snapshot,id::text) into strict line from public.ved_order_items
       where ved_order_id=o.id and id=item and status not in ('cancelled','rejected') for update;
     if p_action='exclude' then
       if reason is null or not exists(select from public.ved_order_items where ved_order_id=o.id and id<>item and status not in ('cancelled','rejected')
          and moq_review_status is distinct from 'rejected') then raise exception 'Укажите причину. Последнюю позицию исключить нельзя';end if;
       update public.ved_order_items set status='cancelled',updated_at=clock_timestamp() where id=item;
       reason:=line||' — '||reason;
     else
       if name is null then raise exception 'Укажите фабрику';end if;
       r:=jsonb_set(r,'{factories}',coalesce(r->'factories','{}'::jsonb)||jsonb_build_object(item::text,name));reason:=line||' — '||name;
     end if;
   elsif p_action='forecast' then
     reason:=concat_ws(' — ',day::text,reason);o.ved_forecast_date:=day;
   elsif p_action='freight' and s='production_confirmed' and name is not null and vehicle is not null then
     r:=r||jsonb_build_object('carrier',name,'vehicle',vehicle);reason:=name||' — '||vehicle;
   elsif (p_action='negotiated' and s='ved_in_work' and r?'consolidator')
      or (p_action='confirmed' and s='ved_in_work' and day>=(r->>'negotiated')::date)
      or (p_action='plannedReady' and s in ('ved_in_work','production_confirmed') and day>=coalesce(o.production_handoff_date,(r->>'confirmed')::date))
      or (p_action='ready' and s='production_confirmed' and day>=o.production_handoff_date)
      or (p_action='customs' and s='in_transit' and day>=o.transit_departure_date)
      or (p_action='released' and s='in_transit' and day>=(r->>'customs')::date) then
     r:=jsonb_set(r,array[p_action],to_jsonb(day));reason:=concat_ws(' — ',day::text,reason);
   else raise exception 'Проверьте последовательность этапов и заполнение полей';end if;
   update public.ved_orders set ved_route=r,ved_forecast_date=o.ved_forecast_date,updated_at=clock_timestamp() where id=o.id;
 else raise exception 'Действие недоступно для этого заказа';end if;
 insert into public.ved_route_history(order_id,actor,employee,action,note) values(o.id,p_actor,employee,p_action,reason);
 return result;
end $$;
revoke all on function public.ved_route_change(uuid,uuid,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.ved_route_change(uuid,uuid,timestamptz,text,jsonb) to service_role;

-- Publish on committed changes, not on reads. The scheduler handles deadlines only.
create table if not exists public.ved_task_keys(
 token text primary key, order_id uuid not null references public.ved_orders(id),
 task_id uuid, created_at timestamptz not null default now()
);
alter table public.ved_task_keys enable row level security;
revoke all on public.ved_task_keys from public,anon,authenticated;

create or replace function public.ved_emit(p_id uuid,p_event text,p_key text,p_body text,p_actor uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare o public.ved_orders%rowtype; title text; dest uuid; author uuid; task uuid; recipients jsonb;
 dep text; key_text text:='ved:'||p_id||':'||p_event||':'||p_key; url text:='/ved/orders/'||p_id;
begin
 select * into strict o from public.ved_orders where id=p_id;
 if o.china_archive_reason is not null or o.order_number like 'TEST-%' then return;end if;
 title:='ВЭД · '||coalesce(o.order_number,o.draft_number,left(o.id::text,8));
 if p_event in ('return','hold','lateProduction','lateShipment') then
   dep:=case when p_event='return' then 'analyst' else 'ved' end;
   dest:=case when dep='analyst' then o.created_by_user_id else o.ved_responsible_user_id end;
   author:=case when dep='analyst' then p_actor else dest end;
   if author is null or not exists(select from public.work_role_access where user_id=dest and system_role=dep and not is_blocked
        and coalesce(permissions->>'orders','1')<>'0') then return;end if;
   insert into public.ved_task_keys(token,order_id) values(key_text,p_id) on conflict do nothing;
   if not found then return;end if;
   insert into public.workspace_tasks(title,urgency,created_by,created_department,target_department,assignee_id,description,related_path,related_label)
     values(left(title||' · '||split_part(p_body,chr(10),1),200),'current',author,'ved',dep,dest,left(p_body,12000),url,left(title,80)) returning id into task;
   update public.ved_task_keys set task_id=task where token=key_text;
   if author<>dest then return;end if;
 end if;
 select jsonb_agg(jsonb_build_object('uid',a.user_id,'kind',case when p_event in ('in_transit','arrived','lateShipment','lateProduction') then 'delivery' else 'order' end,
   'category','ved','severity','info','title',title,'body',left(p_body,900),'href',url,'token',key_text,'rev',p_key,'action',false))
 into recipients from public.work_role_access a where not a.is_blocked and coalesce(a.permissions->>'orders','1')<>'0'
 and case when dest is not null then a.user_id=dest
          when p_event='sent_to_ved' then a.system_role='ved' and coalesce(a.permissions->>'orders','2')='2'
          else (a.system_role='analyst' and a.user_id=o.created_by_user_id) or (a.system_role='procurement' and p_event in ('in_transit','arrived')) end;
 if recipients is not null then perform public.panda_publish_notices(recipients);end if;
end $$;

create or replace function public.ved_route_notify() returns trigger language plpgsql security definer set search_path='' as $$
declare who uuid; msg text; person text; k bigint;
begin
 if tg_table_name='ved_orders' then
   if new.workflow_status is not distinct from old.workflow_status then return new;end if;
   who:=case when new.workflow_status='sent_to_ved' then new.created_by_user_id else new.ved_responsible_user_id end;
   select btrim(concat_ws(' ',first_name,last_name)) into person from public.app_profiles where id=who;
   insert into public.ved_route_history(order_id,actor,employee,action) values(new.id,who,person,new.workflow_status) returning id into k;
   msg:=case new.workflow_status when 'sent_to_ved' then 'Заказ передан в ВЭД' when 'ved_in_work' then 'Заказ принят в работу'
     when 'in_transit' then 'Заказ отправлен' when 'arrived' then 'Заказ прибыл' end;
   if msg is not null then perform public.ved_emit(new.id,new.workflow_status,k::text,msg);end if;
 elsif tg_table_name='ved_order_decisions' then
   if new.action='return' then
     select string_agg(coalesce(x->>'article',x->>'name',x->>'id'),', ') into msg from jsonb_array_elements(new.positions) x;
     perform public.ved_emit(new.order_id,'return',new.id::text,'Доработать позиции заказа'||chr(10)||new.reason||chr(10)||coalesce(msg,''),new.actor_id);
   end if;
 elsif tg_table_name='ved_supply_events' then
   if new.kind='hold' then
     perform public.ved_emit(new.order_id,'hold',new.id::text,'Забрать товар у поставщика'||chr(10)||coalesce(new.article,'')||' · '||new.units||' шт. · '||coalesce(new.note,''));
   elsif new.kind='terms' and new.previous is distinct from new.current_values then
     perform public.ved_emit(new.order_id,'terms',new.id::text,'Изменены условия позиции '||coalesce(new.article,'')||'. Откройте историю изменений.');
   end if;
 elsif tg_table_name='ved_route_history' then
   if new.action='exclude' then perform public.ved_emit(new.order_id,'exclude',new.id::text,'Исключена позиция '||new.note);end if;
 end if;
 return new;
end $$;
drop trigger if exists ved_route_notify on public.ved_orders;
create trigger ved_route_notify after update of workflow_status on public.ved_orders for each row execute function public.ved_route_notify();
do $triggers$
declare t text;
begin
 foreach t in array array['ved_order_decisions','ved_supply_events','ved_route_history'] loop
   execute format('drop trigger if exists ved_notify on public.%I',t);
   execute format('create trigger ved_notify after insert on public.%I for each row execute function public.ved_route_notify()',t);
 end loop;
end $triggers$;

create or replace function public.ved_deadlines() returns void language plpgsql security definer set search_path='' as $$
declare o record; today date:=(now() at time zone 'Asia/Krasnoyarsk')::date;
begin
 for o in select id, workflow_status,case when workflow_status='production_confirmed' then
   coalesce((ved_route->>'plannedReady')::date,production_handoff_date+40)
   else coalesce(ved_forecast_date,(first_sent_to_ved_at at time zone 'Asia/Krasnoyarsk')::date+
    case when coalesce(china_plan_vehicle='container',transport_mode='container' or calculation_scenario='container') then 90 else 80 end,
    expected_arrival_date::date) end due
   from public.ved_orders where china_archive_reason is null and ved_closed_at is null and actual_arrival_date is null
   and ved_responsible_user_id is not null and (workflow_status='in_transit' or (workflow_status='production_confirmed' and not (ved_route?'ready')))
   for update skip locked
 loop
   if o.due<today then perform public.ved_emit(o.id,case when o.workflow_status='in_transit' then 'lateShipment' else 'lateProduction' end,
     o.due::text,case when o.workflow_status='in_transit' then 'Уточнить срок доставки' else 'Уточнить готовность производства' end||' · план '||to_char(o.due,'DD.MM.YYYY'));end if;
 end loop;
end $$;
revoke all on function public.ved_emit(uuid,text,text,text,uuid),public.ved_route_notify(),public.ved_deadlines() from public,anon,authenticated;
grant execute on function public.ved_deadlines() to service_role;
commit;
