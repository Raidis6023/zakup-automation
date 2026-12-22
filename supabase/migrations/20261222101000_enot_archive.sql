begin;

-- A separate lifecycle for catalog visibility. Never remove an ENOT, its
-- aliases, movements, dated costs, ledger rows or shipment history.
create table public.enot_archive (
  master_code text primary key check (master_code ~ '^[0-9A-Z]{6}$'),
  article text not null unique,
  title text not null,
  price_source text,
  approved_cost numeric(12,2) check (approved_cost > 0),
  archived_at timestamptz not null default now(),
  restored_at timestamptz,
  check ((approved_cost is null) = (price_source is null))
);
alter table public.enot_archive enable row level security;
revoke all on public.enot_archive from public, anon, authenticated;
grant select, update(restored_at) on public.enot_archive to service_role;

insert into public.enot_archive(master_code,article,title,approved_cost,price_source) values
 ('00H8K5','913','Детский проектор для рисования, синий',300,'История'),
 ('00HEO4','914','Детский проектор для рисования, розовый',300,'Аналог 00H8K5'),
 ('00JM3R','ДЖ-Тул-1','Джинсы',600,'История'),
 ('00JS7Q','ДЖ-Тул-2','Джинсы',600,'История'),
 ('00JFZS','ДЖ-Тул-3','Джинсы мужские синие',600,'История'),
 ('00J3RU','ДЖ-Тул-4','Джинсы',600,'История'),
 ('00JYBP','ДЖ-Тул-5','Джинсы мужские синие',600,'Аналог ДЖ-Тул-1–4, 6–7'),
 ('00IXNV','ДЖ-Тул-6','Джинсы',600,'История'),
 ('00J9VT','ДЖ-Тул-7','Джинсы мужские синие',600,'История'),
 ('00M5RC','T-200','Таблетки для бачка унитаза, 4 × 50 г',57,'История'),
 ('00MHZA','CT6243','Салфетка автомобильная, 43 × 32 см',76,'История'),
 ('00GQ88','1000','Туалетный блок CleanStream, 3 × 50 г',null,null),
 ('00KAJN','621','Фен-щётка с насадками, 1300 Вт',null,null),
 ('00O730','Коврик напольный 5','Коврик прикроватный',null,null),
 ('00OJAY','Светильник сад 12 Led','Садовый светильник с эффектом пламени',null,null),
 ('00P7QU','орхидея коралл','Искусственная орхидея',null,null),
 ('010F10','Игровой набор Касса','Касса детская',null,null),
 ('01R8GM','бусы_сверкающие','Бусы перламутровые, 3 м',null,null),
 ('01REKL','бусы_прозрачные','Бусы прозрачные, 3 м',null,null),
 ('01RKOK','бусы_серебристые','Бусы серебристые, 3 м',null,null),
 ('01WNZQ','PK-195','Подвесное кресло',null,null),
 ('01ZW37','Лента Светодиод 5 м','Светодиодная лента с пультом, 5 м',null,null),
 ('020276','вак пак 10','Вакуумные пакеты с насосом, 10 шт.',null,null),
 ('0212V0','Газ 400 мл.','Газ для портативных приборов, 400 мл',null,null),
 ('0218YZ','лампа 1','Светильник настенный на магните',null,null),
 ('021F2Y','Р102','Колонка KTS-1057',null,null);

-- Use the same opening date as the original ENOT import. A concurrent
-- conflicting rate aborts the transaction instead of being overwritten.
insert into public.ozon_finance_costs(master_code,valid_from,unit_cost_rub)
select master_code,date '2026-09-01',approved_cost from public.enot_archive
where approved_cost is not null
on conflict (master_code,valid_from) do nothing;
do $$
begin
 if (select count(*) from public.enot_archive) <> 26 or
    (select count(*) from public.enot_archive a join public.ozon_finance_costs c
     on c.master_code=a.master_code and c.valid_from=date '2026-09-01'
        and c.unit_cost_rub=a.approved_cost) <> 11 then
   raise exception 'Проверьте список архива и цены ЕНОТ на 01.09.2026';
 end if;
end $$;

alter table public.enot_archive add column known_ym_offer boolean not null default false;
update public.enot_archive set known_ym_offer=true where master_code in
 ('00J3RU','00MHZA','01R8GM','01REKL','01RKOK','01WNZQ','01ZW37','020276','0212V0','0218YZ','021F2Y');

-- Keep the pre-archive availability per listing (including inactive duplicates).
alter table public.products add column enot_archive_code text, add column enot_was_active boolean;
alter table public.yandex_products add column enot_archive_code text, add column enot_was_active boolean;
alter table public.marketplace_listings add column enot_archive_code text, add column enot_was_active boolean;

create function public.enot_apply_archive() returns trigger
language plpgsql security definer set search_path='' as $$
declare k text:=nullif(btrim(new.master_code),''); target text; ym_article text;
begin
 if tg_op='UPDATE' and old.enot_archive_code is not null and k is null
    and old.master_code is not null then
   new.master_code:=old.master_code;
   k:=nullif(btrim(new.master_code),'');
 end if;
 -- Only fall back for the eleven verified Market offers with an empty ENOT.
 -- Never attach a different code to a ledger or rebind a card.
 if k is null then
   if tg_table_name='yandex_products' then
     ym_article:=new.offer_id;
   elsif tg_table_name='marketplace_listings' then
     if new.marketplace='yandex_market' and new.account_key='main' then
       ym_article:=new.external_id;
     end if;
   end if;
 end if;
 select a.master_code into target from public.enot_archive a
 where a.restored_at is null and (a.master_code=k or
   (a.article=ym_article and a.known_ym_offer));
 if target is not null then
   if tg_op='UPDATE' and old.enot_archive_code is not null then
     new.enot_was_active:=old.enot_was_active;
   else
     new.enot_was_active:=new.is_active;
   end if;
   new.is_active:=false;
 else
   new.enot_was_active:=null;
 end if;
 new.enot_archive_code:=target;
 return new;
end $$;
revoke all on function public.enot_apply_archive() from public,anon,authenticated;

-- Run after the existing ENOT alias triggers, including on catalog resync.
create trigger zz_enot_archive before insert or update of master_code,is_active,offer_id
 on public.products for each row execute function public.enot_apply_archive();
create trigger zz_enot_archive before insert or update of master_code,is_active,offer_id
 on public.yandex_products for each row execute function public.enot_apply_archive();
create trigger zz_enot_archive before insert or update of master_code,is_active,external_id
 on public.marketplace_listings for each row execute function public.enot_apply_archive();

update public.products p set is_active=p.is_active
 where btrim(p.master_code) in (select master_code from public.enot_archive);
update public.yandex_products p set is_active=p.is_active
 where btrim(p.master_code) in (select master_code from public.enot_archive)
 or (nullif(btrim(p.master_code),'') is null and p.offer_id in
  (select article from public.enot_archive where known_ym_offer));
update public.marketplace_listings l set is_active=l.is_active
 where btrim(l.master_code) in (select master_code from public.enot_archive)
 or (l.marketplace='yandex_market' and l.account_key='main' and nullif(btrim(l.master_code),'') is null
     and l.external_id in (select article from public.enot_archive where known_ym_offer));

create function public.enot_restore_listings() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if old.restored_at is not null or new.restored_at is null then
   raise exception 'Карточка уже восстановлена';
 end if;
 update public.products set is_active=enot_was_active where enot_archive_code=new.master_code;
 update public.yandex_products set is_active=enot_was_active where enot_archive_code=new.master_code;
 update public.marketplace_listings set is_active=enot_was_active where enot_archive_code=new.master_code;
 return new;
end $$;
revoke all on function public.enot_restore_listings() from public,anon,authenticated;
create trigger restore_enot after update of restored_at on public.enot_archive
 for each row execute function public.enot_restore_listings();
notify pgrst,'reload schema';
commit;
