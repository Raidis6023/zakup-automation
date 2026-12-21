begin;
-- Keep marketplace ledgers immutable. Dated Ozon rate tables already feed the
-- order and shipment SQL, and now serve as the two shared ENOT histories.
create table public.enot_finance_imports (
  id bigint generated always as identity primary key,
  applied_at timestamptz not null default now(), actor uuid not null,
  payload jsonb not null, before_state jsonb not null, summary jsonb
);
create table public.enot_finance_links (
  market text not null check (market in ('wb','ozon','ym')),
  item text not null check (length(btrim(item)) between 1 and 500),
  article text not null, master_code text check (master_code ~ '^[0-9A-Z]{6}$'),
  hidden boolean not null, batch bigint not null references public.enot_finance_imports,
  primary key (market,item), check(hidden or master_code is not null)
);
create table public.enot_finance_parts (
  bundle text not null, component text not null, report_as_component boolean not null default false, qty integer not null check(qty between 1 and 10000),
  valid_from date not null, primary key(bundle,component), check(bundle<>component)
);
alter table public.enot_finance_imports enable row level security;
alter table public.enot_finance_links enable row level security;
alter table public.enot_finance_parts enable row level security;
revoke all on public.enot_finance_imports, public.enot_finance_links, public.enot_finance_parts from public,anon,authenticated;
grant select,insert,update on public.enot_finance_imports, public.enot_finance_links,public.enot_finance_parts to service_role;
grant usage on sequence public.enot_finance_imports_id_seq to service_role;

-- No deletion. Retain aliases for old transactions even if the seller catalog
-- keeps sending disabled listings or drops their ENOT on a new synchronization.
create function public.enot_keep_listing() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare l public.enot_finance_links%rowtype;
begin
  select * into l from public.enot_finance_links
    where market=tg_argv[0] and item=new.offer_id;
  if found then
    if l.hidden then new.is_active:=false; end if;
    if nullif(btrim(new.master_code),'') is null then new.master_code:=l.master_code; end if;
  end if;
  return new;
end $$;
revoke all on function public.enot_keep_listing() from public,anon,authenticated;
create trigger enot_keep_yandex before insert or update of is_active,master_code
 on public.yandex_products for each row execute function public.enot_keep_listing('ym');
create trigger enot_keep_ozon before insert or update of is_active,master_code
 on public.products for each row execute function public.enot_keep_listing('ozon');

create function public.enot_keep_market_link() returns trigger language plpgsql security invoker set search_path='' as $$
declare l public.enot_finance_links%rowtype;
begin
 if new.account_key<>'main' then return new; end if;
 select * into l from public.enot_finance_links
 where market=case new.marketplace when 'wildberries' then 'wb' when 'yandex_market' then 'ym' when 'ozon' then 'ozon' end
   and item=new.external_id;
 if found then
   if l.hidden then new.is_active:=false; end if;
   if nullif(btrim(new.master_code),'') is null then new.master_code:=l.master_code; end if;
 end if;
 return new;
end $$;
revoke all on function public.enot_keep_market_link() from public,anon,authenticated;
create trigger keep_market_enot before insert or update of master_code,is_active on public.marketplace_listings
 for each row execute function public.enot_keep_market_link();

-- A component can have multiple tariff dates. Re-evaluate the bundle only
-- until the next price of this component and on every other component boundary.
create function public.enot_rollup() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
 if not exists(select 1 from public.enot_finance_parts where component=new.master_code) then return new; end if;
 with affected as (
   select bundle, greatest(valid_from,new.valid_from) as start_day
   from public.enot_finance_parts where component=new.master_code
 ), days as (
   select bundle,start_day as d from affected
   union
   select a.bundle,c.valid_from from affected a join public.enot_finance_parts p using(bundle)
   join public.ozon_finance_costs c on c.master_code=p.component and c.valid_from>=a.start_day
 ), prices as (
   select d.bundle,d.d,p.qty,(select c.unit_cost_rub from public.ozon_finance_costs c
     where c.master_code=p.component and c.valid_from<=d.d order by c.valid_from desc limit 1) as price
   from days d join public.enot_finance_parts p using(bundle)
 )
 insert into public.ozon_finance_costs(master_code,valid_from,unit_cost_rub)
 select bundle,d,round(sum(qty*price),2) from prices group by bundle,d having bool_and(price is not null)
 on conflict(master_code,valid_from) do update set unit_cost_rub=excluded.unit_cost_rub,updated_at=now()
 where ozon_finance_costs.unit_cost_rub is distinct from excluded.unit_cost_rub;
 return new;
end $$;
revoke all on function public.enot_rollup() from public,anon,authenticated;
create trigger enot_rollup_cost after insert or update of unit_cost_rub on public.ozon_finance_costs
 for each row execute function public.enot_rollup();

-- An import is an atomic correction. Preview runs the same constraints in a
-- rollback-only subtransaction. An exact replay never rewrites newer edits.
create function public.enot_finance_import(p_actor uuid,p_data jsonb,p_apply boolean default false)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
 d date := (p_data->>'start')::date;
 rec record; candidate record; pending_wb text[]; native_fail text[]:='{}'; prev jsonb; result jsonb; batch_id bigint;
 costs int; freight int; binds int:=0; archived int:=0; skipped text[]:='{}';
begin
 if not exists(select 1 from public.app_user_access where user_id=p_actor
   and admin_level in ('admin','senior_admin') and not coalesce(is_blocked,false))
 then raise exception 'Недостаточно прав'; end if;
 if d is null or d<date '2020-01-01' or d>current_date or jsonb_typeof(p_data->'rates') is distinct from 'array'
   or jsonb_typeof(p_data->'links') is distinct from 'array' or jsonb_array_length(p_data->'rates') not between 1 and 2500
   or jsonb_array_length(p_data->'links')>5000 then raise exception 'Проверьте дату и состав пакета'; end if;
 perform pg_advisory_xact_lock(746029413);
 select summary into result from public.enot_finance_imports where payload=p_data order by id desc limit 1;
 if found then return result||jsonb_build_object('repeated',true,'saved',true); end if;
 begin
   create temporary table enot_input on commit drop as
   select * from jsonb_to_recordset(p_data->'rates')
    as x(code text,cost bigint,mayak bigint,source text,fresh boolean,parts jsonb,model text);
   alter table pg_temp.enot_input add primary key(code);
   if exists(select 1 from pg_temp.enot_input where code !~ '^[0-9A-Z]{6}$' or cost is null
      or cost not between 1 and 100000000000 or mayak not between 0 and 100000000000)
   then raise exception 'Некорректная ставка или ЕНОТ'; end if;
   create temporary table enot_alias on commit drop as
   select * from jsonb_to_recordset(p_data->'links')
    as x(m text,item text,article text,code text,previous text,hidden boolean);
   alter table pg_temp.enot_alias add primary key(m,item);
   if exists(select 1 from pg_temp.enot_alias where m='wb' and item !~ '^[0-9]{1,18}$')
   then raise exception 'Проверьте артикул WB'; end if;
   lock table public.ozon_finance_costs,public.ozon_finance_mayak in share row exclusive mode;
   if exists(select 1 from pg_temp.enot_input i where i.fresh and i.code in (
     select master_code from public.products union select master_code from public.yandex_products
     union select master_code from public.marketplace_listings union select master_code from public.ozon_finance_costs
     union select master_code from public.ozon_finance_mayak union select master_code from public.enot_finance_links))
   then raise exception 'Один из новых ЕНОТ уже занят'; end if;
   select jsonb_build_object(
     'costs',(select jsonb_agg(to_jsonb(c)) from public.ozon_finance_costs c where master_code in (select code from pg_temp.enot_input)),
     'mayak',(select jsonb_agg(to_jsonb(c)) from public.ozon_finance_mayak c where master_code in (select code from pg_temp.enot_input)),
     'products',(select jsonb_agg(jsonb_build_array(id,offer_id,master_code,is_active)) from public.products where offer_id in (select item from pg_temp.enot_alias where m='ozon')),
     'ym',(select jsonb_agg(jsonb_build_array(id,offer_id,master_code,is_active)) from public.yandex_products where offer_id in (select item from pg_temp.enot_alias where m='ym')),
     'listings',(select jsonb_agg(jsonb_build_array(id,master_code,is_active)) from public.marketplace_listings where account_key='main' and external_id in (select item from pg_temp.enot_alias)),
     'mapping',(select jsonb_agg(to_jsonb(c)) from public.ozon_finance_sku_map c where account_key='main' and offer_id in (select item from pg_temp.enot_alias where m='ozon')),
     'links',(select jsonb_agg(to_jsonb(c)) from public.enot_finance_links c),
     'parts',(select jsonb_agg(to_jsonb(c)) from public.enot_finance_parts c)
   ) into prev;
   insert into public.enot_finance_imports(actor,payload,before_state) values(p_actor,p_data,prev) returning id into batch_id;
   if to_regprocedure('public.get_wb_sync_dashboard()') is not null then
     select array_agg(x->>'nmId') into pending_wb
      from jsonb_array_elements(to_jsonb(public.get_wb_sync_dashboard())->'unmappedProducts') as x;
   end if;
   for rec in select *,case m when 'ym' then 'yandex_market' when 'wb' then 'wildberries' else 'ozon' end as mp from pg_temp.enot_alias order by m,item loop
     if exists(select 1 from (
       select master_code from public.marketplace_listings where marketplace=rec.mp and external_id=rec.item and account_key='main'
       union all select master_code from public.products where rec.m='ozon' and offer_id=rec.item
       union all select master_code from public.yandex_products where rec.m='ym' and offer_id=rec.item
       union all select master_code from public.ozon_finance_sku_map where rec.m='ozon' and offer_id=rec.item and account_key='main'
       union all select master_code from public.enot_finance_links where market=rec.m and item=rec.item
     ) z where nullif(btrim(master_code),'') is not null and master_code is distinct from rec.code and master_code is distinct from rec.previous)
     then skipped:=array_append(skipped,rec.m||' · '||rec.item); continue; end if;
     insert into public.enot_finance_links(market,item,article,master_code,hidden,batch)
       values(rec.m,rec.item,rec.article,rec.code,rec.hidden,batch_id)
       on conflict(market,item) do update set article=excluded.article,master_code=excluded.master_code,hidden=excluded.hidden,batch=excluded.batch;
     -- Prefer the existing registration routines when the marketplace has
     -- not created a products/listings row yet. Already assigned IDs are never
     -- registered twice. Keep exact finance aliases for discontinued items.
     if not rec.hidden and rec.m='ozon' and to_regclass('public.ozon_unlinked_products') is not null then
       for candidate in select id from public.ozon_unlinked_products where offer_id=rec.item and status='pending' loop
         begin
           perform public.assign_ozon_unlinked_master_code(candidate.id,rec.code);
         exception when others then native_fail:=array_append(native_fail,rec.m||' · '||rec.item||' · '||sqlstate); end;
       end loop;
     elsif not rec.hidden and rec.m='wb' and rec.item=any(pending_wb) then
       begin
         perform public.link_wb_master_code(rec.item::bigint,rec.code);
       exception when others then native_fail:=array_append(native_fail,rec.m||' · '||rec.item||' · '||sqlstate); end;
     end if;
     update public.marketplace_listings set master_code=rec.code,is_active=case when rec.hidden then false else is_active end
       where marketplace=rec.mp and account_key='main' and external_id=rec.item and (master_code is distinct from rec.code or rec.hidden and is_active);
     if rec.m='ym' then
       update public.yandex_products set master_code=rec.code,is_active=case when rec.hidden then false else is_active end
        where offer_id=rec.item and (master_code is distinct from rec.code or rec.hidden and is_active);
     elsif rec.m='ozon' then
       update public.products set master_code=rec.code,is_active=case when rec.hidden then false else is_active end
         where offer_id=rec.item and (master_code is distinct from rec.code or rec.hidden and is_active);
       update public.ozon_finance_sku_map set master_code=rec.code where account_key='main' and offer_id=rec.item
         and master_code is distinct from rec.code;
     end if;
     if rec.hidden then archived:=archived+1; else binds:=binds+1; end if;
   end loop;
   insert into public.enot_finance_parts(bundle,component,qty,valid_from,report_as_component)
   select x.code,p.base,p.qty,d,coalesce(x.model=p.base and jsonb_array_length(x.parts)=1,false) from pg_temp.enot_input x
   cross join lateral jsonb_to_recordset(x.parts) p(base text,qty integer)
   on conflict(bundle,component) do update set qty=excluded.qty,valid_from=excluded.valid_from,report_as_component=excluded.report_as_component;
   if exists(select 1 from public.enot_finance_parts a join public.enot_finance_parts b on a.bundle=b.component)
    then raise exception 'Вложенный или циклический комплект'; end if;
   if exists(select 1 from pg_temp.enot_input i join public.enot_finance_parts p on p.bundle=i.code
     left join pg_temp.enot_input x on x.code=p.component group by i.code,i.cost
     having count(x.code)<>count(*) or sum(x.cost*p.qty)<>i.cost)
    then raise exception 'Сумма компонентов отличается от ставки комплекта'; end if;
   -- Preserve earlier versions and any subsequent, separately dated changes.
   -- Do not replace a revised Ozon price with an old reference snapshot.
   insert into public.ozon_finance_costs(master_code,valid_from,unit_cost_rub)
   select code,d,cost/100.0 from pg_temp.enot_input i where parts is null
   on conflict(master_code,valid_from) do update set unit_cost_rub=excluded.unit_cost_rub,updated_at=now()
   where ozon_finance_costs.unit_cost_rub is distinct from excluded.unit_cost_rub and
     (ozon_finance_costs.unit_cost_rub=0 or exists(select 1 from pg_temp.enot_input i
        where i.code=excluded.master_code and i.source in ('Уточнено','Менеджеры','Сверка','Поставка','Коррекция')));
   get diagnostics costs = row_count;
   -- Force evaluation even when every component already had the correct rate.
   update public.ozon_finance_costs c set unit_cost_rub=c.unit_cost_rub
    where c.valid_from=d and c.master_code in (select component from public.enot_finance_parts);
   insert into public.ozon_finance_mayak(master_code,valid_from,unit_cost_rub)
   select code,d,mayak/100.0 from pg_temp.enot_input where mayak is not null
   on conflict(master_code,valid_from) do update set unit_cost_rub=excluded.unit_cost_rub,updated_at=now()
    where ozon_finance_mayak.unit_cost_rub is distinct from excluded.unit_cost_rub and
      exists(select 1 from pg_temp.enot_input i where i.code=excluded.master_code and i.source in ('Менеджеры','Поставка','Коррекция'));
   get diagnostics freight = row_count;
   select jsonb_build_object('saved',p_apply,'start',d,'links',binds,'hidden',archived,'skipped',skipped,'pending',native_fail,
    'rates',count(*),'mayak',count(i.mayak),'updatedCost',costs,'updatedMayak',freight,'newCodes',count(*) filter(where i.fresh),
    'parts',count(i.parts),'different',coalesce(jsonb_agg(i.code) filter(where c.unit_cost_rub is distinct from i.cost/100.0
     or (i.mayak is not null and m.unit_cost_rub is distinct from i.mayak/100.0)),'[]'::jsonb))
    into result from pg_temp.enot_input i left join public.ozon_finance_costs c on c.master_code=i.code and c.valid_from=d
     left join public.ozon_finance_mayak m on m.master_code=i.code and m.valid_from=d;
   if not coalesce(p_apply,false) then raise sqlstate 'P0451' using message='Preview'; end if;
   update public.enot_finance_imports set summary=result where id=batch_id;
 exception when sqlstate 'P0451' then
   if result is null then raise; end if;
 end;
 return result;
end $$;
revoke all on function public.enot_finance_import(uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.enot_finance_import(uuid,jsonb,boolean) to service_role;

-- Manual overwrites of a calculated value would otherwise silently
-- disconnect a bundle from its components until the next price change.
create function public.enot_check_bundle() returns trigger language plpgsql security invoker set search_path='' as $$
declare expected numeric; component_count integer; priced integer;
begin
 select count(*),count(h.price),round(sum(h.qty*h.price),2) into component_count,priced,expected
 from (select p.qty,(select c.unit_cost_rub from public.ozon_finance_costs c
      where c.master_code=p.component and c.valid_from<=new.valid_from order by c.valid_from desc limit 1) as price
   from public.enot_finance_parts p where p.bundle=new.master_code and p.valid_from<=new.valid_from) h;
 if component_count>0 and (priced<>component_count or expected is distinct from new.unit_cost_rub) then
  raise exception 'Себестоимость комплекта рассчитывается по компонентам';
 end if;
 return new;
end $$;
revoke all on function public.enot_check_bundle() from public,anon,authenticated;
create trigger enot_check_bundle before insert or update of unit_cost_rub on public.ozon_finance_costs
 for each row execute function public.enot_check_bundle();

-- Once assigned, editing a dated rate from either local editor updates
-- the same ENOT. Unmapped articles keep their local histories.
create function public.enot_rate_edit() returns trigger language plpgsql security invoker set search_path='' as $$
declare k text;
begin
 if tg_table_name='wb_finance_unit_rates' then
  select min(master_code) into k from (
    select master_code from public.marketplace_listings where marketplace='wildberries' and account_key='main'
      and external_id=new.nm_id and is_active
    union select master_code from public.enot_finance_links where market='wb' and item=new.nm_id
  ) f where nullif(btrim(master_code),'') is not null having count(distinct master_code)=1;
 else k:=new.master_code; end if;
 if nullif(btrim(k),'') is null then return new; end if;
 if new.cost_cents is not null and (tg_op='INSERT' or new.cost_cents is distinct from old.cost_cents) then
   if new.cost_cents<=0 or exists(select from public.enot_finance_parts where bundle=k) then
     raise exception 'Укажите положительный себес. Для комплекта измените ставки компонентов.'; end if;
   insert into public.ozon_finance_costs(master_code,valid_from,unit_cost_rub)
    values(k,new.valid_from,new.cost_cents/100.0)
    on conflict(master_code,valid_from) do update set unit_cost_rub=excluded.unit_cost_rub,updated_at=now();
 end if;
 if new.mayak_cents is not null and (tg_op='INSERT' or new.mayak_cents is distinct from old.mayak_cents) then
   insert into public.ozon_finance_mayak(master_code,valid_from,unit_cost_rub)
    values(k,new.valid_from,new.mayak_cents/100.0)
    on conflict(master_code,valid_from) do update set unit_cost_rub=excluded.unit_cost_rub,updated_at=now();
 end if;
 return new;
end $$;
revoke all on function public.enot_rate_edit() from public,anon,authenticated;
create trigger enot_wb_edit after insert or update on public.wb_finance_unit_rates
 for each row execute function public.enot_rate_edit();
create trigger enot_ym_edit after insert or update on public.yandex_finance_rates
 for each row execute function public.enot_rate_edit();

notify pgrst, 'reload schema';
commit;
