begin;
-- One procurement decision per ENOT. Marketplace status, stock and financial
-- links remain independent. Historical runs are retained.
create table if not exists public.proc_assortment (
  master_code text primary key check (master_code=btrim(master_code) and master_code<>''),
  source text not null check(source in ('china','russia','partner','kit','stopped','unknown')),
  product_id uuid references public.products(id) on delete set null,
  updated_by uuid,
  version uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now()
);
alter table public.proc_assortment enable row level security;
revoke all on public.proc_assortment from public,anon,authenticated;
drop trigger if exists proc_refresh on public.proc_assortment;
create trigger proc_refresh after insert or update or delete on public.proc_assortment
for each statement execute function public.proc_mark_dirty();

-- Scope seller aliases to procurement. Never use partial article matches,
-- overwrite an explicit code or restore disabled listings.
-- Evaluate the reviewed allowlist against local data only. No raw order
-- lines or identifiers are stored in the repository. Do not infer by name.
create table if not exists public.proc_approved_imports (
 code text primary key, article text not null, title text not null,
 wb text, ozon text, renamed boolean not null
);
alter table public.proc_approved_imports enable row level security;
with approved(ck,ak,wk,ok,renamed) as (values
 ('08aa291af5d41269866e2805c76856afcad42ade023196b305ee02d78bb7dc9e','72e47b74a4de68087d06ee459f7ce9f3734d926d5a9292219daff032781c7332','4f90aa1db7ec029185d1cdf736361e0faf1ba294243e3cf0498075426cc26248',null,true),
 ('8241aaed5e05cfc8a669e80e887263040a7141a68147f192c26a34dc1ba404db','a0c69a811c945f7afcd02eaefef9fb4692f2fad9de167c0a3eaabf1ba0521a85','c5e02d7e20357e4a5e6a91ae6bf3738cfd30490894253b2f68406e2ec624b8a6',null,true),
 ('e155abade97062d7c687a1881108255fe0473d9874a1a180e2565a6a379f597d','23b98b4a870e658d22825e23ccf97264d78612446b487c82080a935fdb6007ae','c57e44a0c7123136fd18cf4f28fe85d68e7d371e3511b105d7fca6857d081cef',null,true),
 ('bcc76c95b023f91df322208ce006bf0326ea880f235cf8465095b6f0c3f8ad0d','71a69d79dcae98e4b070bebff18f6d23b6ac89262ae8d6d0d1c50e32a5ebb93b','3a8bfe5bcf170efd49fbcdab095d5539020ced9b843ab33c9e0d52173a2adb05',null,true),
 ('718b25110d17590334fc6aac49765bf96372675c93b142286d2ae7cf6707cc20','769eb01dfeb390be95ec7646f0f19bc41bbf0249f94943362a48073e0fe082f0','b8fe5fa1d81d4dbd927e2d446204a065c3274cb09b74afc4ba7667a5dc62baa3','3aaf6272838e40f76a4f2685fbeb3442f90ce6d0c2c27d606df82a1e07dc9163',false),
 ('9eeecb6cc41701c5cd50f390d752a48846089f16198339de0224fcf980495d9b','ea8308a95400a24eb63f7f747018fdbbdb410002e8dc7435c24c57671c8ce74c','819e52f9712c53c1c615cc75c093b036c2e3deda7a373706a2b25bcedf311c68',null,false),
 ('4cfdea54d4b15fe64b48c5cb134d3ca8d330852d338e98faceb98f25351eeb06','b5d73592f7852234488fe23bc4c0a0de06b6513c6a2a03804b8fef37305d878b','eda80c2379d3c82b71caddbda8bfa9bd360b63b443e30c3f11d80530a9e2f5dd',null,false),
 ('7eba19142bedaa04c270992272252ce3958946df9313e349106b0e9041300600','be34fbffe2eac9a24d841949637e73353e1d4140f0cad20c4fc01177f78cbf21','6243d88d2178b3e60829856b19a952a3bbc371fc888ca490aebc2603638d68e3',null,false),
 ('a0da42e4c884d547787d153b60138eeb7a01b9fa5434cb719d038f9b6434a67c','0ed75c53df34d6323ec121ea03a0454403d97b201709dea4f1483bcbe11a2385','d7e2230c6f41a86594dfc6a631a11a5882140aa9d626ca92adfb227acfb45a2f',null,false),
 ('bc482471e758dd0acd350cd9a03bd298c379944f60c226ef73025b7102805801','47b9c58553530c6fe54d61d8b21fe527ed056795d11090e86e63e134f7b6810f','8e60bed90f7224fdaa1bc7a7df0bee453bd9856c2553e640d10bb1700a8c9f5a',null,false),
 ('716b26fa910a3b3c6995c139ab1ff33d9bb092571e89a6783819cedd09572158','a41a2bc4e8d19349e430f7e68c7077067dccb15a8ea3b66cd32efd46f1b6dcac',null,'2e9d1f670d7aa961b0b273732525ed5ccc8757a4cc43097ad491988486c7f5ba',false)
), codes as (select btrim(master_code) code from public.products
 union select btrim(master_code) from public.marketplace_listings
 union select btrim(master_code) from public.enot_finance_links
 union select btrim(master_code) from public.yandex_products
), names as (
 select btrim(our_article_snapshot) item from public.ved_order_items
 union select btrim(offer_id) from public.products
 union select btrim(seller_article) from public.marketplace_listings
 union select btrim(external_id) from public.marketplace_listings
 union select btrim(item) from public.enot_finance_links
 union select nm_id::text from public.wb_stock_product_snapshots
), keys as materialized (
 select item,encode(sha256(convert_to(item,'UTF8')),'hex') k from names where nullif(item,'') is not null
)
insert into public.proc_approved_imports(code,article,title,wb,ozon,renamed)
 select c.code,coalesce(article.item,c.code),
   coalesce((select min(nullif(p.name,'')) from public.products p where btrim(p.master_code)=c.code),
   (select min(nullif(l.seller_article,'')) from public.marketplace_listings l where btrim(l.master_code)=c.code),
   article.item,c.code),w.item,z.item,a.renamed
 from codes c join approved a on encode(sha256(convert_to(c.code,'UTF8')),'hex')=a.ck
 left join keys article on article.k=a.ak left join keys w on w.k=a.wk left join keys z on z.k=a.ok
 on conflict(code) do nothing;
revoke all on public.proc_approved_imports from public,anon,authenticated;

-- Bootstrap only once. A product created later, even by the old import
-- screen, must first be reviewed by an analyst.
do $seed$
declare r record; target uuid; matches int;
begin
 if to_regclass('public.proc_china_products') is not null then return; end if;
 insert into public.proc_assortment(master_code,source,product_id)
 select btrim(master_code),'china',id from public.products
 where is_active and supply_origin='own_import' and nullif(btrim(master_code),'') is not null;

 -- Only existing codes. The 7 g samples have no approved procurement links.
 insert into public.proc_assortment(master_code,source)
 select code, case when encode(sha256(convert_to(code,'UTF8')),'hex')='b816da0b70ae47d173a8d7aa32a71e4777818eeca841e2c183b15a84b050cb5e' then 'stopped' else 'partner' end
 from (select btrim(master_code) code from public.products
 union select btrim(master_code) from public.marketplace_listings
 union select btrim(master_code) from public.enot_finance_links
 union select btrim(master_code) from public.yandex_products) candidates
 where encode(sha256(convert_to(code,'UTF8')),'hex') in (
      'b816da0b70ae47d173a8d7aa32a71e4777818eeca841e2c183b15a84b050cb5e',
      '0813070fec8242a51220427276dae20948cded4d5ef47ce924e786cb9cb2e29b',
      'eb6e7d4e8805349a624555261816cd5b2fe52cb5b4d13efd74083820d28a1532',
      '9402765e37c259fe6313d22b6e0a7e74054515133cf14241d566d78af3656260',
      '24ecaef218fae20723487d721f678f5b59f5a1524cc417c6cf1ff1f08ca6c9f6',
      '75fe08a0904e31fd674305f5d4348e8fcfb8006c7bd6d809ad65e31a391bee34') and (
 exists(select from public.products where btrim(master_code)=code and is_active)
 or exists(select from public.marketplace_listings where btrim(master_code)=code and account_key='main' and is_active)
 or exists(select from public.enot_finance_links where btrim(master_code)=code and not hidden)
 or exists(select from public.yandex_products where btrim(master_code)=code and is_active))
 on conflict(master_code) do update set source=excluded.source,product_id=null;
 for r in select * from public.proc_approved_imports a
   where not exists(select from public.proc_assortment where master_code=a.code)
 loop
   -- Do not seed unrelated installations with production data.
   if not exists(select from public.products where is_active and (btrim(master_code)=r.code
        or (nullif(btrim(master_code),'') is null and btrim(offer_id)=r.ozon)))
     and not exists(select from public.marketplace_listings where btrim(master_code)=r.code and is_active and account_key='main')
     and not exists(select from public.enot_finance_links where btrim(master_code)=r.code and not hidden)
     and not exists(select from public.ved_orders o join public.ved_order_items i on o.id=i.ved_order_id
       where o.created_by_name='Импорт внешних заказов' and encode(sha256(convert_to(o.order_number,'UTF8')),'hex') in ('5fe2d09f72aaabee2847040f3a638968ddc68a0a3ff0e847062674c2da69f648',
      '8965569e1760118dc04ffc2936c23d9ae0278c089ffdb7935a59325025f505da')
       and btrim(i.our_article_snapshot)=r.article and o.china_archive_reason is null)
   then continue; end if;

   select count(*),(array_agg(id order by id))[1] into matches,target
   from public.products where btrim(master_code)=r.code and is_active;
   if matches>1 then
     select count(*),(array_agg(id order by id))[1] into matches,target
     from public.products where btrim(master_code)=r.code and is_active and btrim(offer_id)=r.article;
     if matches<>1 then continue; end if;
   elsif matches=0 then
     -- WB-only products need a packing record, not a fictional marketplace listing.
     if exists(select from public.products where btrim(offer_id)=r.article
          or btrim(master_code)=r.code or to_jsonb(products)->>'enot_archive_code'=r.code)
     then continue; end if;
     insert into public.products(id,master_code,offer_id,name,is_active,supply_origin)
       values(gen_random_uuid(),r.code,r.article,r.title,true,'own_import') returning id into target;
   end if;
   insert into public.proc_assortment(master_code,source,product_id) values(r.code,'china',target);
 end loop;
end $seed$;

create or replace view public.proc_china_products as
 select p.* from public.products p join public.proc_assortment a on a.product_id=p.id
 and a.master_code=btrim(p.master_code) where p.is_active and a.source='china';

create or replace view public.proc_assortment_catalog as
 with codes as (
   select btrim(master_code) code from public.products where is_active
   union select btrim(master_code) from public.marketplace_listings where account_key='main' and is_active
   union select btrim(master_code) from public.enot_finance_links where not hidden
   union select btrim(master_code) from public.yandex_products where is_active
   union select master_code from public.proc_assortment
 )
 select c.code, coalesce(a.source,'unknown') as source, a.version,
   a.product_id, coalesce(p.options,'[]'::jsonb) options, x.article,
   exists(select from public.proc_china_products z where btrim(z.master_code)=c.code) included,
   (a.master_code is null and approved.code is not null) review_import
 from codes c left join public.proc_assortment a on a.master_code=c.code
 left join public.proc_approved_imports approved on approved.code=c.code
 left join lateral (
   select jsonb_agg(jsonb_build_object('id',id,'article',offer_id,'title',name) order by offer_id,id) options
   from public.products where is_active and btrim(master_code)=c.code
 ) p on true
 left join lateral (
   select min(coalesce(nullif(btrim(seller_article),''),external_id)) article from public.marketplace_listings
   where account_key='main' and is_active and btrim(master_code)=c.code
 ) x on true where nullif(c.code,'') is not null;
revoke all on public.proc_china_products,public.proc_assortment_catalog from public,anon,authenticated;
grant select on public.proc_china_products,public.proc_assortment_catalog to service_role;

create or replace function public.proc_set_source(p_code text,p_source text,p_id uuid,p_version uuid,p_actor uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_actor is null or p_source is null or p_source not in ('china','russia','partner','kit','stopped','unknown')
   or not exists(select from public.proc_assortment_catalog where code=p_code) then return false; end if;
 if p_source='china' then
   perform 1 from public.products where id=p_id and btrim(master_code)=p_code and is_active for share;
   if not found then return false; end if;
 else p_id:=null; end if;
 if p_version is null then
   insert into public.proc_assortment(master_code,source,product_id,updated_by)
   values(p_code,p_source,p_id,p_actor) on conflict do nothing;
 else
   update public.proc_assortment set source=p_source,product_id=p_id,updated_by=p_actor,
     updated_at=now(),version=gen_random_uuid() where master_code=p_code and version=p_version;
 end if;
 return found;
end $$;
revoke all on function public.proc_set_source(text,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.proc_set_source(text,text,uuid,uuid,uuid) to service_role;

-- Alias projection for Ozon FBO rows without an ENOT. Only the exact seller
-- offer is eligible. No edits to products.master_code or marketplace cards.
create or replace view public.proc_product_keys as
 select p.id,p.is_active,p.offer_id,coalesce(nullif(btrim(p.master_code),''),a.code) master_code
 from public.products p left join public.proc_approved_imports a on btrim(p.offer_id)=a.ozon
   and p.is_active and not exists(select from public.products q where q.id<>p.id and q.is_active and btrim(q.offer_id)=a.ozon)
   and not exists(select from public.marketplace_listings l where lower(l.marketplace)='ozon'
     and l.account_key='main' and btrim(l.external_id)=a.ozon
     and (l.is_active is not true or l.china_procurement_enabled is not true or nullif(btrim(l.master_code),'')<>a.code));
create or replace view public.proc_listing_keys as
 with candidates as (
   select code,'wildberries' market,wb item from public.proc_approved_imports where wb is not null
   union all select code,'ozon',ozon from public.proc_approved_imports where ozon is not null
   union select a.code,'ozon',btrim(p.offer_id)
   from public.proc_approved_imports a join public.products p on btrim(p.master_code)=a.code
   where a.renamed and p.is_active
     and nullif(btrim(p.offer_id),'') is not null and btrim(p.offer_id)<>a.article
     and not exists(select from public.products q where q.id<>p.id and q.is_active and btrim(q.offer_id)=btrim(p.offer_id))
 ), aliases as (
   select a.* from candidates a where not exists(
     select from public.enot_finance_links f where f.market=case a.market when 'wildberries' then 'wb' else 'ozon' end and btrim(f.item)=a.item
       and (f.hidden or nullif(btrim(f.master_code),'')<>a.code))
   and not exists(select from public.marketplace_listings l where l.account_key='main'
     and lower(l.marketplace)=a.market and btrim(l.external_id)=a.item
     and (l.is_active is not true or l.china_procurement_enabled is not true or nullif(btrim(l.master_code),'')<>a.code))
 )
 select l.is_active,l.china_procurement_enabled,l.account_key,lower(l.marketplace) marketplace,
   btrim(l.external_id) external_id,coalesce(nullif(btrim(l.master_code),''),a.code) master_code
 from public.marketplace_listings l left join aliases a
   on l.account_key='main' and lower(l.marketplace)=a.market and btrim(l.external_id)=a.item
 union all
 select true,true,'main',a.market,a.item,a.code from aliases a
 where not exists(select from public.marketplace_listings l where l.account_key='main'
   and lower(l.marketplace)=a.market and btrim(l.external_id)=a.item);
revoke all on public.proc_product_keys,public.proc_listing_keys from public,anon,authenticated;

-- Keep the existing FBW / FBY coverage checks, returns and date windows.
-- Patch only the named catalog lookups. Abort if any expected anchor drifts.
do $patch$
declare fn regprocedure; src text; part record;
begin
 for fn in select distinct f from (values
   ('public.run_china_calculation_v9_preview()'::regprocedure),
   ('public.proc_available_plan_inputs(uuid)'::regprocedure),
   ('public.get_china_transport_plan_inputs(uuid)'::regprocedure),
   ('public.proc_save_packaging(uuid,timestamptz,uuid,text,jsonb)'::regprocedure)
 ) t(f) loop
   src:=replace(pg_get_functiondef(fn),chr(13),'');
   if strpos(src,'public.proc_china_products')>0 then continue; end if;
   for part in select * from (values
     ('run_china_calculation_v9_preview',$a$p.supply_origin = 'own_import'$a$,'p.id in (select id from public.proc_china_products)'),
     ('run_china_calculation_v9_preview','FROM public.products p'||chr(10)||'        WHERE nullif(btrim(p.master_code)', 'FROM public.proc_product_keys p WHERE nullif(btrim(p.master_code)'),
     ('run_china_calculation_v9_preview','JOIN public.products p'||chr(10)||'          ON p.id = s.product_id','JOIN public.proc_product_keys p ON p.id = s.product_id'),
     ('run_china_calculation_v9_preview','FROM public.marketplace_listings l'||chr(10)||'        JOIN procurement_products','FROM public.proc_listing_keys l JOIN procurement_products'),
     ('proc_available_plan_inputs',$a$p.supply_origin='own_import'$a$,'p.id in (select id from public.proc_china_products)'),
     ('proc_available_plan_inputs','and (p_run_id is null or i.id is not null)',''),
     ('proc_available_plan_inputs','stock_summary() s join public.products p','stock_summary() s join public.proc_product_keys p'),
     ('get_china_transport_plan_inputs','JOIN public.products p ON p.id = i.product_id','JOIN public.proc_china_products p ON p.id = i.product_id'),
     ('proc_save_packaging',$a$supply_origin='own_import'$a$,'id in (select id from public.proc_china_products)'),
     ('_plan_inputs','ozon_sales_daily s JOIN public.products p','ozon_sales_daily s JOIN public.proc_product_keys p'),
     ('_plan_inputs','public.marketplace_listings l JOIN catalog','public.proc_listing_keys l JOIN catalog')
   ) t(signature,anchor,substitution) where strpos(fn::text,signature)>0 loop
     if strpos(src,part.anchor)=0 then raise exception 'Unexpected definition % at %',fn,part.anchor; end if;
     src:=replace(src,part.anchor,part.substitution);
   end loop;
   execute src;
 end loop;
end $patch$;

-- Reserve only unambiguous active imported quantities. A later receipt
-- still comes from 1C. Do not write to physical stock.
with targets as (
 select o.order_number,i.id,p.id product_id,count(*) over(partition by o.order_number,a.code) matches
 from public.ved_orders o join public.ved_order_items i on o.id=i.ved_order_id
 join public.proc_approved_imports a on a.article=btrim(i.our_article_snapshot)
 join public.proc_china_products p on btrim(p.master_code)=a.code
 where o.created_by_name='Импорт внешних заказов' and o.china_archive_reason is null
   and (o.created_at at time zone 'Asia/Krasnoyarsk')::date=date '2026-10-21'
   and o.actual_arrival_date is null and o.workflow_status in ('sent_to_ved','ved_in_work','production_confirmed','in_transit')
   and i.status not in ('rejected','cancelled')
   and encode(sha256(convert_to(o.order_number||'|'||a.code||'|'||trim_scale(coalesce(i.order_quantity,i.quantity)::numeric)::text,'UTF8')),'hex') in (
      '5aaf9a3aeafd5607464e550cebe2499044fabfa32e7b53ac07f59701be9f79bd',
      '90a64f5c7aeb9da966c8658031488778beebc8269bde2368730452670dbb560e',
      '6d679445eb468572cb23ae00ba0d65da23183cb0fb7bb07c3873310c849ff8bd',
      'f0b2826602a1f0fae203761d4b2ebbfcad3f66abab4447ce262deffb5e2e321d',
      '2f2ea9a4df8e0965aa08f9acda39a9bb20d6aaf2d9e3174726f66697ed3dd61c')
)
update public.ved_order_items i set product_id=t.product_id from targets t
where i.id=t.id and t.matches=1 and i.product_id is null;
insert into public.proc_refresh_queue default values on conflict do nothing;
commit;
