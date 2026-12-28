begin;
-- AVD is supplied by VED at production handoff. This code identifies the original request.
alter table public.ved_orders
  add column if not exists draft_number text,
  add column if not exists draft_title text check (length(btrim(draft_title)) between 1 and 100);
create unique index if not exists ved_orders_draft_number_uq on public.ved_orders(draft_number)
  where draft_number is not null;

create table if not exists public.ved_draft_counters (
  creation_year integer primary key,
  last_number bigint not null check (last_number>0)
);
alter table public.ved_draft_counters enable row level security;
revoke all on public.ved_draft_counters from public,anon,authenticated,service_role;

create or replace function public.ved_assign_draft_number()
returns trigger language plpgsql security definer set search_path='' as $$
declare y integer; serial_no text;
begin
  if tg_op='UPDATE' and old.draft_number is not null then
    new.draft_number:=old.draft_number;
    return new;
  end if;
  new.draft_number:=null;
  if new.workflow_status in ('draft','returned_for_edit')
     and new.preparation_department in ('procurement','analytics')
     and new.created_by_name is distinct from 'Импорт внешних заказов' then
    y:=extract(year from coalesce(new.created_at,now()) at time zone 'Asia/Krasnoyarsk')::int;
    insert into public.ved_draft_counters as c(creation_year,last_number) values(y,1)
      on conflict (creation_year) do update set last_number=c.last_number+1
      returning last_number::text into serial_no;
    new.draft_number:='ЗК-'||y||'-'||lpad(serial_no,greatest(4,length(serial_no)),'0');
  end if;
  return new;
end $$;
revoke all on function public.ved_assign_draft_number() from public,anon,authenticated;
drop trigger if exists ved_assign_draft_number on public.ved_orders;
create trigger ved_assign_draft_number before insert or update of draft_number,workflow_status,preparation_department
  on public.ved_orders for each row execute function public.ved_assign_draft_number();

-- Backfill current drafts in deterministic order without updating lifecycle or AVD fields.
do $$
declare row_id uuid;
begin
  for row_id in select id from public.ved_orders where draft_number is null
    and preparation_department in ('procurement','analytics') and workflow_status in ('draft','returned_for_edit')
    and created_by_name is distinct from 'Импорт внешних заказов'
    order by created_at,id
  loop
    update public.ved_orders set draft_number=null where id=row_id;
  end loop;
end $$;

-- Use the very same position checks as the handoff page. Incomplete totals must
-- never masquerade as the price, mass or volume of a complete order.
create or replace view public.ved_draft_overview as
select o.id,o.created_by_user_id,o.created_by_name,o.created_at,o.order_number,o.draft_number,o.draft_title,
  o.workflow_status,o.first_sent_to_ved_at,o.china_plan_vehicle,o.selected_capacity_m3,
  coalesce(o.transport_mode,o.calculation_scenario) transport_mode,o.transport_variant,
  s.positions, greatest(0,s.positions-jsonb_array_length(public.get_ved_order_handoff_readiness(o.id)->'problem_items')) ready_positions,
  s.cost_cny,s.weight_kg,s.volume_m3
from public.ved_orders o cross join lateral (
  select count(*)::int positions,
    case when bool_and(coalesce(i.order_quantity,0)>0 and coalesce(i.unit_price_cny,0)>0)
      then sum(i.order_quantity*i.unit_price_cny) end cost_cny,
    case when bool_and(coalesce(i.cartons,0)>0 and coalesce(i.carton_weight_kg_snapshot,0)>0)
      then sum(i.cartons*i.carton_weight_kg_snapshot) end weight_kg,
    case when bool_and(coalesce(i.cartons,0)>0 and coalesce(i.carton_volume_m3_snapshot,0)>0)
      then sum(i.cartons*i.carton_volume_m3_snapshot) end volume_m3
  from public.ved_order_items i where i.ved_order_id=o.id and i.moq_review_status is distinct from 'rejected'
) s
where o.draft_number is not null and o.china_archive_reason is null
 and ((o.preparation_department='procurement' and o.workflow_status='draft')
   or (o.preparation_department in ('procurement','analytics') and o.workflow_status='returned_for_edit'));
revoke all on public.ved_draft_overview from public,anon,authenticated;
grant select on public.ved_draft_overview to service_role;
commit;
