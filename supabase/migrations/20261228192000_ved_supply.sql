begin;
-- Keep arrival as the physical state, independently of business closure.
alter table public.ved_orders add column if not exists ved_forecast_date date,
 add column if not exists ved_closed_at timestamptz,
 add column if not exists ved_closed_by uuid;
alter table public.ved_order_items add column if not exists analyst_units integer,
 add column if not exists below_moq_note text;

create table if not exists public.ved_supply_events(
 id bigint generated always as identity primary key,
 order_id uuid not null references public.ved_orders(id),
 item_id uuid references public.ved_order_items(id), target_id uuid references public.ved_orders(id),
 kind text not null check(kind in ('terms','hold','dispatch','close')),
 units integer check(units>0), article text, previous jsonb, current_values jsonb,
 actor_id uuid not null, employee text not null, note text, happened_at timestamptz not null default clock_timestamp()
);
create index if not exists ved_supply_by_order on public.ved_supply_events(order_id,id desc);
create index if not exists ved_supply_by_item on public.ved_supply_events(item_id,kind);
alter table public.ved_supply_events enable row level security;
revoke all on public.ved_supply_events from public,anon,authenticated,service_role;
grant select on public.ved_supply_events to service_role;

-- Include goods transferred from previous orders in the actual load.
create or replace function public.ved_check_transfers(p_order uuid) returns void language plpgsql
security definer set search_path='' as $$
declare kg numeric; volume numeric; capacity numeric; missing integer;
begin
 if not exists(select from public.ved_supply_events where target_id=p_order and kind='dispatch') then return;end if;
 select coalesce(selected_capacity_m3,case china_plan_vehicle when 'container' then 68 when 'truck_90' then 90 when 'truck_100' then 100 end)
 into capacity from public.ved_orders where id=p_order;
 with cargo as (
  select i.id,coalesce(i.order_quantity,i.quantity,0)-coalesce((select sum(units) from public.ved_supply_events e where e.item_id=i.id and e.kind='hold'),0) qty
  from public.ved_order_items i where i.ved_order_id=p_order and i.status not in ('rejected','cancelled')
  union all select item_id,units from public.ved_supply_events where target_id=p_order and kind='dispatch'
 ), boxes as (
  select ceil(c.qty::numeric/nullif(i.units_per_carton_snapshot,0)) n,i.carton_volume_m3_snapshot v,i.carton_weight_kg_snapshot w
  from cargo c join public.ved_order_items i on c.id=i.id where c.qty>0
 )
 select sum(n*w),sum(n*v),count(*) filter(where coalesce(n,0)<=0 or coalesce(w,0)<=0 or coalesce(v,0)<=0)
 into kg,volume,missing from boxes;
 if missing>0 or capacity is null then raise exception 'Уточните вместимость транспорта и характеристики коробов';end if;
 if kg>(case when capacity=68 then 22000 else 20000 end) or volume>capacity then raise exception 'С учётом отложенных товаров превышены вес или объём отправки'; end if;
end $$;
revoke all on function public.ved_check_transfers(uuid) from public,anon,authenticated;

create or replace function public.ved_supply_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.workflow_status='in_transit' then perform public.ved_check_transfers(new.id);end if;
 if new.workflow_status='sent_to_ved' and old.workflow_status in ('draft','returned_for_edit') then
   update public.ved_order_items set analyst_units=coalesce(analyst_units,order_quantity),below_moq_note=null
    where ved_order_id=new.id and status not in ('rejected','cancelled');
 end if;
 if new.workflow_status='production_confirmed' and old.workflow_status='ved_in_work'
   and new.created_by_name is distinct from 'Импорт внешних заказов' and exists(
     select from public.ved_order_items where ved_order_id=new.id and status not in ('rejected','cancelled')
     and moq_review_status is distinct from 'rejected' and order_quantity<moq_quantity and nullif(btrim(below_moq_note),'') is null
   ) then raise exception 'Зафиксируйте договорённость с поставщиком по позициям ниже MOQ'; end if;
 if (new.china_archive_reason is not null or new.workflow_status='cancelled') and
  exists(select from public.ved_supply_events where (order_id=new.id or target_id=new.id) and kind in ('hold','dispatch'))
 then raise exception 'Нельзя отменить заказ с отложенным товаром'; end if;
 if old.ved_closed_at is not null and new.workflow_status is distinct from old.workflow_status then raise exception 'Заказ закрыт'; end if;
 return new;
end $$;
drop trigger if exists ved_supply_guard on public.ved_orders;
create trigger ved_supply_guard before update of workflow_status,china_archive_reason on public.ved_orders
 for each row execute function public.ved_supply_guard();

create or replace view public.ved_supplier_reserves as
 select i.id item_id,o.id order_id,o.order_number,i.our_article_snapshot article,i.product_name_snapshot title,
 sum(case when e.kind='hold' then e.units else -e.units end)::integer remaining,
 sum(case when e.kind='hold' then e.units else 0 end)::integer held,
 max(e.note) filter(where kind='hold') supplier
 from public.ved_supply_events e join public.ved_order_items i on e.item_id=i.id
 join public.ved_orders o on o.id=i.ved_order_id
 where e.kind in ('hold','dispatch') group by i.id,o.id;
create or replace view public.ved_pending_arrivals as
 select o.id from public.ved_orders o where o.workflow_status='arrived' and o.china_archive_reason is null
 and o.arrival_confirmed_at is not null and not exists(
   select from public.own_stock_snapshots s where s.imported_at>o.arrival_confirmed_at
    and s.snapshot_date>=coalesce(o.actual_arrival_date,o.arrival_confirmed_at::date));
revoke all on public.ved_supplier_reserves, public.ved_pending_arrivals from public,anon,authenticated;
grant select on public.ved_supplier_reserves,public.ved_pending_arrivals to service_role;

create or replace function public.ved_supply_change(p_actor uuid,p_order uuid,p_action text,p_item uuid,
 p_units integer,p_moq integer,p_target uuid,p_note text,p_expected jsonb) returns void
 language plpgsql security definer set search_path='' as $$
declare employee text:=public.ved_order_manager(p_actor); o public.ved_orders%rowtype;
 i public.ved_order_items%rowtype; prior jsonb; revised jsonb; reserve integer; n timestamptz:=clock_timestamp();
begin
 if employee is null then raise exception 'Нет прав ВЭД'; end if;
 if length(p_note)>1000 then raise exception 'Комментарий слишком длинный'; end if;
 perform 1 from public.ved_orders where id in (p_order,p_target) order by id for update;
 select * into strict o from public.ved_orders where id=p_order and china_archive_reason is null;
 if p_action='close' then
   if o.workflow_status<>'arrived' or o.ved_closed_at is not null then raise exception 'Проверьте прибытие и статус заказа'; end if;
   update public.ved_orders set ved_closed_at=n,ved_closed_by=p_actor,updated_at=n where id=o.id;
   insert into public.ved_supply_events(order_id,kind,actor_id,employee) values(o.id,'close',p_actor,employee);
   return;
 end if;
 select * into strict i from public.ved_order_items where id=p_item and ved_order_id=o.id and status not in ('rejected','cancelled')
   and moq_review_status is distinct from 'rejected' for update;
 if p_units is null or p_units<1 then raise exception 'Укажите количество'; end if;
 if p_action='terms' then
   if o.workflow_status<>'ved_in_work' or p_actor is distinct from o.ved_responsible_user_id or p_moq is null or p_moq<1
      or coalesce(i.units_per_carton_snapshot,0)<1 or p_units%i.units_per_carton_snapshot<>0
   then raise exception 'Проверьте ответственного, MOQ и кратность коробу';end if;
   prior:=jsonb_build_object('qty',i.order_quantity,'moq',i.moq_quantity,'price',i.unit_price_cny);
   if p_expected is distinct from prior then raise exception 'Условия изменились. Обновите заказ';end if;
   if p_units<p_moq and nullif(btrim(p_note),'') is null then raise exception 'Укажите договорённость с поставщиком';end if;
   update public.ved_order_items set cartons=p_units/i.units_per_carton_snapshot,manual_cartons_override=true,
    order_quantity=p_units,moq_quantity=p_moq,moq_confirmed_at=n,moq_confirmed_by_user_id=p_actor,
    order_terms_confirmed_at=n,order_terms_confirmed_by_user_id=p_actor,moq_excess_review_required=false,
    moq_review_status='not_required',below_moq_note=case when p_units<p_moq then btrim(p_note) end,
    coverage_after_order_days=null,updated_at=n where id=i.id;
   revised:=jsonb_build_object('qty',p_units,'moq',p_moq,'price',i.unit_price_cny);
 elsif p_action='hold' then
   if o.workflow_status<>'production_confirmed' or p_units>coalesce(i.order_quantity,0)
    or nullif(btrim(p_note),'') is null or exists(select from public.ved_supplier_reserves where item_id=i.id)
   then raise exception 'Проверьте количество, поставщика и статус производства'; end if;
 elsif p_action='dispatch' then
   select remaining into reserve from public.ved_supplier_reserves where item_id=i.id;
   if o.workflow_status not in ('in_transit','arrived') or p_units>coalesce(reserve,0) or p_target=o.id
    or not exists(select from public.ved_orders where id=p_target and workflow_status='production_confirmed' and china_archive_reason is null)
   then raise exception 'Проверьте остаток и заказ для отправки'; end if;
 else raise exception 'Неизвестное действие'; end if;
 insert into public.ved_supply_events(order_id,item_id,target_id,kind,units,article,previous,current_values,actor_id,employee,note)
 values(o.id,i.id,case when p_action='dispatch' then p_target end,p_action,p_units,i.our_article_snapshot,prior,revised,p_actor,employee,btrim(p_note));
 if p_action='dispatch' then perform public.ved_check_transfers(p_target);end if;
 update public.ved_orders set updated_at=n where id=o.id or (p_action='dispatch' and id=p_target);
end $$;
revoke all on function public.ved_supply_guard(),public.ved_supply_change(uuid,uuid,text,uuid,integer,integer,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ved_supply_change(uuid,uuid,text,uuid,integer,integer,uuid,text,jsonb) to service_role;

-- Split committed goods only at dispatch. A carry-over is not another purchase.
create or replace view public.ved_cargo_parts as
 with parts as (
  select i.id item_id,i.ved_order_id order_id,coalesce(i.order_quantity,i.quantity,0)-coalesce(r.held,0) units,false held
  from public.ved_order_items i left join public.ved_supplier_reserves r on r.item_id=i.id
  union all select item_id,order_id,remaining,true from public.ved_supplier_reserves where remaining>0
  union all select item_id,target_id,units,false from public.ved_supply_events where kind='dispatch'
 )
 select i.product_id,i.our_article_snapshot,o.id order_id,p.units,
  case when p.held then 'supplier' when pending.id is not null then 'bridge' else 'ordered' end kind,
  case when p.held or pending.id is not null then null
    when o.ved_forecast_date is not null then o.ved_forecast_date
    when o.first_sent_to_ved_at is not null then (o.first_sent_to_ved_at at time zone 'Asia/Krasnoyarsk')::date+
      case when coalesce(o.china_plan_vehicle='container',o.transport_mode='container' or o.calculation_scenario='container') then 90 else 80 end
    else o.expected_arrival_date::date end as day
 from parts p join public.ved_order_items i on i.id=p.item_id join public.ved_orders o on o.id=p.order_id
 left join public.ved_pending_arrivals pending on pending.id=o.id
 where p.units>0 and i.status not in ('rejected','cancelled') and o.china_archive_reason is null
 and (p.held or pending.id is not null or o.workflow_status in ('sent_to_ved','ved_in_work','production_confirmed','in_transit'));
revoke all on public.ved_cargo_parts from public,anon,authenticated;
grant select on public.ved_cargo_parts to service_role;
do $$
declare fn regprocedure; def text; start_idx int; end_idx int;
begin
 foreach fn in array array['public.proc_available_plan_inputs(uuid)'::regprocedure,'public.get_china_transport_plan_inputs(uuid)'::regprocedure] loop
   def:=replace(pg_get_functiondef(fn),chr(13),'');
   if strpos(def,'public.ved_cargo_parts')>0 then continue; end if;
   start_idx:=strpos(def,'booked AS ('); end_idx:=strpos(def,'covered AS (');
   if start_idx=0 or end_idx<=start_idx or strpos(def,$a$'orderId',b.order_id$a$)=0 then raise exception 'Unexpected booking SQL %',fn; end if;
   def:=left(def,start_idx-1)||$part$booked AS (
    select c.enot,i.order_id,i.day,i.units,i.kind from public.ved_cargo_parts i
    join catalog c on c.product_id=i.product_id or (i.product_id is null and c.offer_id=btrim(i.our_article_snapshot)
      and 1=(select count(*) from public.products p where p.is_active and btrim(p.offer_id)=btrim(i.our_article_snapshot)))
   ),
   $part$||substr(def,end_idx);
   execute replace(def,$a$'orderId',b.order_id$a$,$a$'orderId',b.order_id,'kind',b.kind$a$);
 end loop;
end $$;

-- Existing VED editor still owns carton, price and delivery term validation.
-- Record before/after in the same transaction, taking the identity from the API.
create or replace function public.ved_save_audited(p_actor uuid,p_item uuid,p_values jsonb) returns jsonb
language plpgsql security definer set search_path='public' as $$
declare who text:=public.ved_order_manager(p_actor); i public.ved_order_items%rowtype;
 j public.ved_order_items%rowtype; result jsonb;
begin
 if who is null then raise exception 'Нет прав ВЭД'; end if;
 perform 1 from public.ved_orders where id=(select ved_order_id from public.ved_order_items where id=p_item)
  and ved_closed_at is null and china_archive_reason is null for update;
 if not found then raise exception 'Заказ недоступен'; end if;
 select * into strict i from public.ved_order_items where id=p_item for update;
 select to_jsonb(public.update_ved_order_item_by_ved(p_item_id=>p_item,p_our_article=>p_values->>'article',
    p_unit_price_cny=>(p_values->>'price')::numeric,p_units_per_carton=>(p_values->>'units')::integer,
    p_carton_volume_m3=>(p_values->>'volume')::numeric,p_carton_weight_kg=>(p_values->>'weight')::numeric,
    p_incoterm=>p_values->>'incoterm',p_port=>p_values->>'port',p_ved_comment=>p_values->>'note',
    p_actor_name=>who,p_actor_user_id=>p_actor,p_actor_role=>'ved')) into result;
 select * into strict j from public.ved_order_items where id=p_item;
 if (i.unit_price_cny,i.order_quantity,i.moq_quantity) is distinct from (j.unit_price_cny,j.order_quantity,j.moq_quantity) then
   if i.order_quantity is distinct from j.order_quantity or i.moq_quantity is distinct from j.moq_quantity then
    if exists(select from public.ved_orders where id=i.ved_order_id and workflow_status<>'ved_in_work') then
     raise exception 'Количество уже передано в производство';end if;
    update public.ved_order_items set below_moq_note=null where id=i.id;
   end if;
   insert into public.ved_supply_events(order_id,item_id,kind,article,previous,current_values,actor_id,employee,note)
   values(i.ved_order_id,i.id,'terms',j.our_article_snapshot,
     jsonb_build_object('qty',i.order_quantity,'moq',i.moq_quantity,'price',i.unit_price_cny),
     jsonb_build_object('qty',j.order_quantity,'moq',j.moq_quantity,'price',j.unit_price_cny),
     p_actor,who,p_values->>'note');
 end if;
 return result;
end $$;
revoke all on function public.ved_save_audited(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ved_save_audited(uuid,uuid,jsonb) to service_role;
commit;
