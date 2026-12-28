begin;
-- Resolve renames without changing historical marketplace rows or their assignments.
create or replace view public.ozon_resolved_skus as
with latest as (
 select id from public.ozon_fbo_replenishment_runs where status='success'
 order by created_at desc,id desc limit 1
), observed as materialized (
 select distinct i.ozon_sku::text sku,i.product_id from public.ozon_fbo_replenishment_items i
 join latest r on i.calculation_run_id=r.id where i.ozon_sku::text ~ '^[1-9][0-9]*$'
), verified(sk,pk) as (values
 ('9daf6442d9eac02888f3ab4be1f3384d51907ffffbe5eaf1d55b7dc6600413e5','200cd7df0fa754d120a13d943674cfa5612d7b9531d8194ede585e339f66f584'),
 ('c48b4a08b7140b8d7082ced06d30eece0bbba2ab03baa0de2c0312b4097dc0a6','225819bc6e264c26cf89e9aacedd5244bcafa6c5361e14acaeecee37f71136ff'),
 ('5f39857258799e60ac067056855f2ad363440a509f2cdb65e0cd2aada5356542','f0324d07877cd252ab3a6d7eb97eb4ff06cb1ecc2679f38ccf0741592eb18942'),
 ('3004f1afb645161ef29cde21faaeae1a7a006ef0f8cb4765e7192dfa7c533f95','97c6e8911ba3e525c007ff71f57442939e3444adcda2a52743280cc60a3faab4')
), evidence as (
 select * from observed
 union select f.sku,p.id from verified v
 join (select distinct sku::text sku from public.ozon_finance_sku_map where account_key='main') f on encode(sha256(convert_to(f.sku,'UTF8')),'hex')=v.sk
 join public.products p
 on encode(sha256(convert_to(p.ozon_product_id::text||'|'||btrim(p.master_code),'UTF8')),'hex')=v.pk
 where not exists(select from observed o where o.sku=f.sku or o.product_id=p.id)
), unique_skus as (
 select sku,(array_agg(product_id))[1] product_id from evidence group by sku having count(*)=1
), candidates as (
 select e.sku,p.offer_id,btrim(p.master_code) code
 from unique_skus e join public.products p on p.id=e.product_id and p.is_active
 where nullif(btrim(p.master_code),'') is not null and nullif(btrim(p.offer_id),'') is not null
 and not exists(select from public.products q where q.id<>p.id and q.is_active and q.offer_id=p.offer_id)
), finance as (
 select account_key,sku::text sku,offer_id,nullif(btrim(master_code),'') code from public.ozon_finance_sku_map
), matched as (
 select coalesce(f.account_key,'main') account_key,coalesce(f.sku,c.sku) sku,
  f.offer_id original,f.code explicit_code,c.offer_id,c.code,
  coalesce(c.code is not null and (f.code is null or f.code=c.code)
    and not exists(select from public.enot_finance_links l where l.market='ozon'
     and l.item in (f.offer_id,c.offer_id) and (l.hidden or btrim(l.master_code)<>c.code))
    and not exists(select from public.products q where q.is_active and q.offer_id=f.offer_id
     and nullif(btrim(q.master_code),'')<>c.code)
    and not exists(select from public.marketplace_listings l where l.account_key='main' and l.marketplace='ozon'
     and l.external_id in (c.offer_id,f.offer_id) and (not l.is_active or nullif(btrim(l.master_code),'')<>c.code)),false) ok
 from finance f full join candidates c on f.account_key='main' and f.sku=c.sku
)
select account_key,sku,case when ok then offer_id else original end offer_id,
 case when ok then code else explicit_code end master_code from matched where ok or original is not null or explicit_code is not null;
revoke all on public.ozon_resolved_skus from public,anon,authenticated;
grant select on public.ozon_resolved_skus to service_role;

do $$
declare fn regprocedure; def text;
begin
 foreach fn in array array['public.sku_list_live_catalog()'::regprocedure,'public.sku_list_ozon_buyouts(date,date,text)'::regprocedure] loop
   def:=pg_get_functiondef(fn);
   if position('public.ozon_resolved_skus' in def)>0 then continue; end if;
   if position('public.ozon_finance_sku_map' in def)=0 then raise exception 'Unexpected SKU source %',fn; end if;
   execute replace(def,'public.ozon_finance_sku_map','public.ozon_resolved_skus');
 end loop;
end $$;
commit;
