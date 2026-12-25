-- Read only published accruals. Preserve original operations and report UUIDs.
create index if not exists ozon_seller_campaign_day_idx on public.ozon_finance_accruals
 (account_key,day,run_id,type_id,unit_number) where sku is null and type_id in ('41','54');

create or replace function public.ozon_seller_campaigns(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path=public as $$
 with charges as (
 select d.day,a.type_id,btrim(a.unit_number) campaign,
   sum(round(a.amount*100)) cents,
   sum(greatest(0,-round(a.amount*100))) gross,
   count(*)=count(distinct coalesce(nullif(a.raw->>'accrual_id',''),'row:'||a.row_index)) valid
 from public.ozon_finance_sync_days d join public.ozon_finance_accruals a
 on a.account_key=d.account_key and a.day=d.day and a.run_id=d.active_run_id
 where d.account_key='main' and d.day between p_from and p_to
 and a.sku is null and a.type_id in ('41','54')
 group by d.day,a.type_id,btrim(a.unit_number)
 ), weights as (
 select day,campaign_id,jsonb_agg(jsonb_build_object('sku',sku,'expense',expense_rub) order by sku) items
 from public.ozon_finance_ad_sku_daily where account_key='main' and day between p_from and p_to
 and expense_rub>0 group by day,campaign_id
 )
 select jsonb_build_object(
 'days',(select coalesce(jsonb_agg(day),'[]') from public.ozon_finance_sync_days
 where account_key='main' and day between p_from and p_to and active_run_id is not null),
 'awaiting',coalesce((select jsonb_agg(distinct w.day) from weights w
 where not exists(select 1 from charges billed where billed.day=w.day and billed.type_id='41'
 and billed.campaign=w.campaign_id)),'[]'),
 'charges',coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('items',coalesce(w.items,'[]'))
 order by c.day,c.type_id,c.campaign),'[]'))
 from charges c left join weights w on c.type_id='41' and w.day=c.day and w.campaign_id=c.campaign
$$;
revoke all on function public.ozon_seller_campaigns(date,date) from public,anon,authenticated;
grant execute on function public.ozon_seller_campaigns(date,date) to service_role;

-- Dated campaign membership, including multi-SKU campaigns. Never infer a historical SKU
-- from the campaign's present-day contents or a spreadsheet.
create or replace view public.ozon_campaign_sku_history with (security_invoker=true) as
 select account_key,day,campaign_id,sku,expense_rub,synced_at
 from public.ozon_finance_ad_sku_daily where expense_rub>0;
revoke all on public.ozon_campaign_sku_history from public,anon,authenticated;
grant select on public.ozon_campaign_sku_history to service_role;

-- Never reuse a legacy coverage bit without verifying every current Seller ID.
create or replace view public.ozon_seller_ad_coverage with (security_invoker=true) as
 select d.account_key,d.day from public.ozon_finance_sync_days d
 where d.account_key='main' and not exists(
 select 1 from public.ozon_campaign_sku_history h where h.account_key=d.account_key and h.day=d.day
 and not exists(select 1 from public.ozon_finance_accruals billed where billed.account_key=d.account_key
 and billed.day=d.day and billed.run_id=d.active_run_id and billed.type_id='41'
 and btrim(billed.unit_number)=h.campaign_id))
 and not exists(
 select 1 from public.ozon_finance_accruals a
 where a.account_key=d.account_key and a.day=d.day and a.run_id=d.active_run_id
 and a.sku is null and a.type_id in ('41','54')
 group by a.type_id,a.unit_number
 having sum(a.amount)<>0 and (
 coalesce(btrim(a.unit_number),'') !~ '^[0-9]{4,20}$'
 or count(*)<>count(distinct coalesce(nullif(a.raw->>'accrual_id',''),'row:'||a.row_index))
 or (a.type_id='41' and not exists(
 select 1 from public.ozon_campaign_sku_history h where h.account_key=d.account_key
 and h.day=d.day and h.campaign_id=btrim(a.unit_number)))
 or (a.type_id='54' and -sum(a.amount) is distinct from (
 select (select round(sum((x->>'expense')::numeric),2) from jsonb_array_elements(s.items) x)
 from public.ozon_cpo_snapshots s where s.account_key=d.account_key and s.day=d.day
 order by s.received_at desc,s.report_id desc limit 1))
 ));
revoke all on public.ozon_seller_ad_coverage from public,anon,authenticated;
grant select on public.ozon_seller_ad_coverage to service_role;

-- A retry must not destroy the earlier SKU breakdown or replace a real
-- observation with an empty response. Retain revisions independently of P&L.
create table if not exists public.ozon_ad_sku_revisions(
 archived_at timestamptz not null default now(), previous_row jsonb not null);
alter table public.ozon_ad_sku_revisions enable row level security;
revoke all on public.ozon_ad_sku_revisions from public,anon,authenticated;
grant select,insert on public.ozon_ad_sku_revisions to service_role;
create or replace function public.ozon_preserve_ad_sku()
returns trigger language plpgsql security invoker set search_path=public as $$
begin
 if old.expense_rub>0 and new.expense_rub=0 then return old; end if;
 if old.expense_rub is distinct from new.expense_rub then
   insert into public.ozon_ad_sku_revisions(previous_row) values(to_jsonb(old));
 end if;
 return new;
end $$;
revoke all on function public.ozon_preserve_ad_sku() from public,anon,authenticated;
create or replace trigger ozon_preserve_ad_sku before update on public.ozon_finance_ad_sku_daily
 for each row execute function public.ozon_preserve_ad_sku();

-- Keep a durable record of completed requests before a new attempt.
create table if not exists public.ozon_ad_replay_history(
 task_id bigint not null, finished_at timestamptz not null, snapshot jsonb not null,
 primary key(task_id,finished_at));
alter table public.ozon_ad_replay_history enable row level security;
revoke all on public.ozon_ad_replay_history from public,anon,authenticated;
grant select,insert on public.ozon_ad_replay_history to service_role;

create or replace function public.ozon_requeue_missing_promotions(p_today date)
returns table(day date) language plpgsql security invoker set search_path=public as $$
#variable_conflict use_column
declare missing jsonb;
begin
 -- A completed product list cannot certify a Seller campaign it never included.
 with billed as (
 select d.day,a.type_id,btrim(a.unit_number) campaign,sum(a.amount) amount
 from public.ozon_finance_sync_days d join public.ozon_finance_accruals a
 on a.account_key=d.account_key and a.run_id=d.active_run_id and a.day=d.day
 where d.account_key='main' and d.day>=date '2026-11-01' and d.day<p_today
 and a.sku is null and a.type_id in ('41','54')
 group by d.day,a.type_id,btrim(a.unit_number) having sum(a.amount)<>0
 ), gaps as (
 select b.day,b.campaign from billed b where b.type_id='41'
 and not exists(select 1 from public.ozon_campaign_sku_history h
 where h.account_key='main' and h.day=b.day and h.campaign_id=b.campaign)
 union
 select b.day,'CPO_SELECTED' from billed b where b.type_id='54'
 group by b.day having -sum(b.amount) is distinct from (
 select (select round(sum((x->>'expense')::numeric),2) from jsonb_array_elements(s.items) x)
 from public.ozon_cpo_snapshots s where s.account_key='main' and s.day=b.day
 order by s.received_at desc,s.report_id desc limit 1)
 )
 select coalesce(jsonb_agg(to_jsonb(g)),'[]') into missing from gaps g;

 insert into public.ozon_finance_ad_sync_jobs(account_key,date_from,date_to,status)
 select distinct 'main',g.day,g.day,'pending' from jsonb_to_recordset(missing) g(day date,campaign text)
 where g.campaign ~ '^[0-9]{4,20}$|^CPO_SELECTED$'
 on conflict(account_key,date_from,date_to) do nothing;

 insert into public.ozon_ad_replay_history
 select t.id,t.updated_at,to_jsonb(t) from jsonb_to_recordset(missing) g(day date,campaign text)
 join public.ozon_finance_ad_sync_jobs j on j.account_key='main' and j.date_from=g.day and j.date_to=g.day
 join public.ozon_finance_ad_campaign_tasks t on t.job_id=j.id and t.day=g.day and t.campaign_id=g.campaign
 where t.status='complete' and t.updated_at<now()-interval '48 hours'
 on conflict do nothing;
 with added as (
 insert into public.ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to,status)
 select j.id,g.campaign,g.day,g.day,'pending'
 from jsonb_to_recordset(missing) g(day date,campaign text)
 join public.ozon_finance_ad_sync_jobs j on j.account_key='main' and j.date_from=g.day and j.date_to=g.day
 where g.campaign ~ '^[0-9]{4,20}$|^CPO_SELECTED$'
 on conflict(job_id,campaign_id,day) do update set status='pending',metrics_ready=false,
 report_uuid=null,last_error=null,updated_at=now()
 where ozon_finance_ad_campaign_tasks.status='complete'
 and exists(select 1 from public.ozon_ad_replay_history h
 where h.task_id=ozon_finance_ad_campaign_tasks.id and h.finished_at=ozon_finance_ad_campaign_tasks.updated_at)
 returning job_id
 )
 update public.ozon_finance_ad_sync_jobs j set status='pending',rediscover=false,updated_at=now(),last_error=null
 where j.id in (select job_id from added) and j.status='complete';
 return query select distinct g.day from jsonb_to_recordset(missing) g(day date,campaign text);
end $$;
revoke all on function public.ozon_requeue_missing_promotions(date) from public,anon,authenticated;
grant execute on function public.ozon_requeue_missing_promotions(date) to service_role;
select * from public.ozon_requeue_missing_promotions((now() at time zone 'Asia/Krasnoyarsk')::date);

create or replace function public.ozon_campaign_links()
returns jsonb language sql stable security invoker set search_path=public as $$
 select jsonb_build_object('observed',coalesce((select jsonb_agg(l) from (
    select sku.key as sku,min(p.offer_id) as offer_id,min(p.master_code) as master_code
    from public.ozon_sales_daily s join public.products p on p.id=s.product_id
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(s.raw_payload->'ozon_skus')='array'
       then s.raw_payload->'ozon_skus' else '[]'::jsonb end) sku(key)
    where sku.key ~ '^[1-9][0-9]+$'
    group by sku.key having count(distinct p.offer_id)=1 and count(distinct p.master_code)=1
      and bool_and(nullif(btrim(p.offer_id),'') is not null and nullif(btrim(p.master_code),'') is not null)
  ) l),'[]'),
 'mapping',coalesce((select jsonb_agg(jsonb_build_object('sku',m.sku,'offer_id',m.offer_id,'master_code',m.master_code))
 from public.ozon_finance_sku_map m where m.account_key='main'),'[]'),
 'products',coalesce((select jsonb_agg(jsonb_build_object('offer_id',p.offer_id,'master_code',p.master_code))
 from public.products p),'[]'))
$$;
revoke all on function public.ozon_campaign_links() from public,anon,authenticated;
grant execute on function public.ozon_campaign_links() to service_role;
