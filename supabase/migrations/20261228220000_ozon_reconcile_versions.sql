-- CPC amounts are attribution evidence only. Seller ledger generations stay immutable.
create table if not exists public.ozon_cpc_versions(
 day date not null,campaign text not null,report_id text not null,
 received_at timestamptz not null default clock_timestamp(),prior_rows jsonb not null,
 reported_rows jsonb not null,missing_skus text[] not null,headers text[] not null,
 seller numeric,accepted boolean not null,reason text,primary key(day,campaign,report_id)
);
create table if not exists public.ozon_cpc_review(
 day date not null,campaign text not null,seller numeric not null,
 original numeric not null,requested_at timestamptz not null default now(),
 reviewed_at timestamptz,report_id text,primary key(day,campaign,seller)
);
alter table public.ozon_cpc_versions enable row level security;
alter table public.ozon_cpc_review enable row level security;
revoke all on public.ozon_cpc_versions,public.ozon_cpc_review from public,anon,authenticated;
grant select,insert on public.ozon_cpc_versions to service_role;
grant select,insert,update on public.ozon_cpc_review to service_role;

alter table public.ozon_finance_ad_sku_daily
 add column if not exists adjustment_rub numeric(18,4),
 add column if not exists bonus_rub numeric(18,4),
 add column if not exists gross_rub numeric(18,4),
 add column if not exists confirmed_report text,
 add column if not exists retired boolean not null default false;

create or replace function public.ozon_preserve_ad_sku()
returns trigger language plpgsql security invoker set search_path=public as $$
begin
 if new.account_key='main' and new.confirmed_report is null and exists(
   select 1 from public.ozon_cpc_versions v where v.day=new.day and v.campaign=new.campaign_id and v.accepted
 ) then return null; end if;
 if tg_op='UPDATE' then
   if old.expense_rub>0 and new.expense_rub=0 and new.confirmed_report is not distinct from old.confirmed_report then return old; end if;
   if old.expense_rub is distinct from new.expense_rub then
    insert into public.ozon_ad_sku_revisions(previous_row) values(to_jsonb(old));
   end if;
 end if;
 return new;
end $$;
create or replace trigger ozon_preserve_ad_sku before insert or update on public.ozon_finance_ad_sku_daily
 for each row execute function public.ozon_preserve_ad_sku();

create or replace view public.ozon_cpc_comparison with(security_invoker=true) as
 with bills as (
 select d.day,btrim(a.unit_number) campaign,-sum(a.amount) seller
 from public.ozon_finance_sync_days d join public.ozon_finance_accruals a
 on a.account_key=d.account_key and a.day=d.day and a.run_id=d.active_run_id
 where d.account_key='main' and a.type_id='41' and a.sku is null
 group by d.day,btrim(a.unit_number)
 ), costs as (
 select day,campaign_id campaign,sum(expense_rub) net,sum(coalesce(gross_rub,expense_rub)) gross,
 sum(adjustment_rub) adjustment,sum(bonus_rub) bonus
 from public.ozon_finance_ad_sku_daily where account_key='main' and not retired
 group by day,campaign_id
 )
 select day,campaign,b.seller,c.net,c.gross,c.adjustment,c.bonus,
 round(coalesce(c.net,0)-coalesce(b.seller,0),2) gap
 from bills b full join costs c using(day,campaign);
revoke all on public.ozon_cpc_comparison from public,anon,authenticated;
grant select on public.ozon_cpc_comparison to service_role;

-- A new bill gets one independent verification. Never cancel a provider request.
create or replace function public.ozon_review_cpc(p_today date)
returns table(day date) language plpgsql security invoker set search_path=public as $$
#variable_conflict use_column
declare x record; jid bigint; t public.ozon_finance_ad_campaign_tasks%rowtype;
begin
 perform pg_advisory_xact_lock(hashtext('ozon:review:cpc'));
 for x in select c.* from public.ozon_cpc_comparison c
 where c.day>=greatest(date '2026-12-01',p_today-60) and c.day<p_today
 and c.campaign ~ '^[0-9]{4,20}$' and c.seller>0 and c.net>0 and c.gap<>0
 and not exists(select 1 from public.ozon_cpc_review r where r.day=c.day and r.campaign=c.campaign and r.seller=c.seller)
 order by abs(c.gap) desc
 loop
   insert into public.ozon_finance_ad_sync_jobs(account_key,date_from,date_to,status)
   values('main',x.day,x.day,'pending') on conflict(account_key,date_from,date_to) do nothing;
   select id into strict jid from public.ozon_finance_ad_sync_jobs where account_key='main' and date_from=x.day and date_to=x.day;
   select * into t from public.ozon_finance_ad_campaign_tasks where job_id=jid and day=x.day and campaign_id=x.campaign for update;
   if found then
     if t.date_to is distinct from x.day or t.status in ('requested','failed') then continue; end if;
     if t.status in ('complete','archived') or (t.status='pending' and t.metrics_ready) then
       insert into public.ozon_ad_replay_history values(t.id,t.updated_at,to_jsonb(t)) on conflict do nothing;
       update public.ozon_finance_ad_campaign_tasks set status='pending',metrics_ready=false,report_uuid=null,
       last_error=null,updated_at=now() where id=t.id;
     end if;
   else
     insert into public.ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to,status)
     values(jid,x.campaign,x.day,x.day,'pending');
   end if;
   insert into public.ozon_cpc_review(day,campaign,seller,original) values(x.day,x.campaign,x.seller,x.net);
 end loop;
 return query select distinct r.day from public.ozon_cpc_review r join public.ozon_cpc_comparison c using(day,campaign,seller)
 where r.reviewed_at is null and c.gap<>0 and r.day<p_today;
end $$;
revoke all on function public.ozon_review_cpc(date) from public,anon,authenticated;
grant execute on function public.ozon_review_cpc(date) to service_role;

-- Serialize the validated ZIP, its task checkpoints and all changes to the projection.
create or replace function public.ozon_publish_cpc(p_report text,p_reports jsonb)
returns int language plpgsql security invoker set search_path=public as $$
declare f jsonb; t public.ozon_finance_ad_campaign_tasks%rowtype; d date; oldrows jsonb; items jsonb;
 absent text[]; bill numeric; total numeric; reason text; held int:=0; n int; h text[];
begin
 if nullif(p_report,'') is null then raise exception 'Missing CPC UUID'; end if;
 for f in select * from jsonb_array_elements(p_reports) order by value->>'id' loop
   select a.* into strict t from public.ozon_finance_ad_campaign_tasks a join public.ozon_finance_ad_sync_jobs j on j.id=a.job_id
   where a.id=(f->>'id')::bigint and j.account_key='main' and a.campaign_id=f->>'campaign'
     and a.report_uuid=p_report and a.status in ('requested','complete') for update of a;
   if t.status='complete' then continue; end if;
   h:=array(select jsonb_array_elements_text(f->'headers'));
   if t.day is null or t.date_to is null or t.day>t.date_to or cardinality(h)=0 or jsonb_typeof(f->'rows') is distinct from 'array'
     or exists(select from jsonb_array_elements(f->'rows') z where (z->>'day')::date not between t.day and t.date_to
       or z->>'day' is null or coalesce(z->>'sku','') !~ '^[0-9]+$' or coalesce((z->>'expense_rub')::numeric,-1)<0)
     then raise exception 'Invalid CPC report'; end if;
   n:=0;
   for d in select generate_series(t.day,t.date_to,'1 day'::interval)::date loop
     perform pg_advisory_xact_lock(hashtext('ozon:cpc:'||d||':'||t.campaign_id));
     if exists(select from public.ozon_cpc_versions where day=d and campaign=t.campaign_id and report_id=p_report) then
       select n+count(*)::int into n from public.ozon_finance_ad_sku_daily where account_key='main'
        and day=d and campaign_id=t.campaign_id and not retired;
       continue;
     end if;
     select coalesce(jsonb_agg(z order by z->>'sku'),'[]'),coalesce(sum((z->>'expense_rub')::numeric),0)
       into items,total from jsonb_array_elements(f->'rows') z where (z->>'day')::date=d;
     if exists(select from jsonb_array_elements(items) i group by i->>'sku' having count(*)>1)
       then raise exception 'Duplicate CPC SKU'; end if;
     select coalesce(jsonb_agg(to_jsonb(s) order by sku),'[]'),
       coalesce(array_agg(sku) filter(where not exists(select from jsonb_array_elements(items) i where i->>'sku'=s.sku)),'{}')
     into oldrows,absent from public.ozon_finance_ad_sku_daily s
     where account_key='main' and day=d and campaign_id=t.campaign_id and not retired;
     select seller into bill from public.ozon_cpc_comparison where day=d and campaign=t.campaign_id;
     reason:=case
       when exists(select from public.ozon_cpc_versions where day=d and campaign=t.campaign_id and accepted and received_at>t.updated_at) then 'STALE'
       when total=0 and (bill>0 or exists(select from jsonb_array_elements(oldrows) o where (o->>'expense_rub')::numeric>0)) then 'EMPTY'
       when round(total,2) is distinct from bill and not coalesce((f->>'balanced')::boolean,false)
         and bill>0 and (select round(sum((o->>'expense_rub')::numeric),2) from jsonb_array_elements(oldrows) o)=bill then 'PREVIOUS_BALANCED'
       when exists(select from jsonb_array_elements(oldrows) o where (o->>'expense_rub')::numeric>0 and not exists(
         select from jsonb_array_elements(items) i where i->>'sku'=o->>'sku' and (i->>'expense_rub')::numeric>0))
         and round(total,2) is distinct from bill and not coalesce((f->>'balanced')::boolean,false) then 'UNVERIFIED_REMOVAL'
     end;
     insert into public.ozon_cpc_versions(day,campaign,report_id,prior_rows,reported_rows,missing_skus,headers,seller,accepted,reason)
     values(d,t.campaign_id,p_report,oldrows,items,absent,h,bill,reason is null,reason);
     if reason is null then
       update public.ozon_finance_ad_sku_daily set retired=true,expense_rub=0,views=0,clicks=0,carts=0,orders=0,revenue_rub=0,
        gross_rub=0,adjustment_rub=null,bonus_rub=null,confirmed_report=p_report,synced_at=now()
       where account_key='main' and day=d and campaign_id=t.campaign_id and sku=any(absent);
       insert into public.ozon_finance_ad_sku_daily as s
        (day,campaign_id,sku,expense_rub,views,clicks,carts,orders,revenue_rub,metrics_version,gross_rub,adjustment_rub,bonus_rub,confirmed_report)
       select d,t.campaign_id,z.sku,z.expense_rub,z.views,z.clicks,z.carts,z.orders,z.revenue_rub,1,z.gross_rub,z.adjustment_rub,z.bonus_rub,p_report
       from jsonb_to_recordset(items) z(sku text,expense_rub numeric,views bigint,clicks bigint,carts bigint,orders bigint,revenue_rub numeric,
         gross_rub numeric,adjustment_rub numeric,bonus_rub numeric)
       on conflict(account_key,day,sku,campaign_id) do update set expense_rub=excluded.expense_rub,views=excluded.views,
        clicks=excluded.clicks,carts=excluded.carts,orders=excluded.orders,revenue_rub=excluded.revenue_rub,metrics_version=1,
        retired=false,confirmed_report=p_report,synced_at=now(),gross_rub=excluded.gross_rub,adjustment_rub=excluded.adjustment_rub,bonus_rub=excluded.bonus_rub;
       n:=n+jsonb_array_length(items);
     else
       n:=n+jsonb_array_length(oldrows);
       held:=held+1;
     end if;
     update public.ozon_cpc_review set reviewed_at=now(),report_id=p_report
      where day=d and campaign=t.campaign_id and seller=bill and reviewed_at is null;
   end loop;
   update public.ozon_finance_ad_campaign_tasks set status='complete',rows_saved=n,metrics_ready=true,
    source_headers=h,last_error=null,updated_at=now() where id=t.id;
 end loop;
 return held;
end $$;
revoke all on function public.ozon_publish_cpc(text,jsonb) from public,anon,authenticated;
grant execute on function public.ozon_publish_cpc(text,jsonb) to service_role;

-- Numeric services are counted once, at the deepest available level. A POSTING
-- can contain multiple fees. Neither the parent nor its children are rebooked.
create table if not exists public.ozon_type_runs(
 run_id uuid primary key, day date not null, breakdown jsonb not null
);
create table if not exists public.ozon_type_refresh(
 id boolean primary key default true check(id), started timestamptz not null, finished timestamptz,
 wanted text[], dictionary jsonb
);
create table if not exists public.ozon_type_history(
 received timestamptz primary key, previous jsonb, confirmed jsonb not null
);
alter table public.ozon_type_runs enable row level security;
alter table public.ozon_type_refresh enable row level security;
alter table public.ozon_type_history enable row level security;
revoke all on public.ozon_type_runs,public.ozon_type_refresh,public.ozon_type_history from public,anon,authenticated;
grant select,insert on public.ozon_type_runs,public.ozon_type_history to service_role;
grant select,insert,update on public.ozon_type_refresh to service_role;

create or replace function public.ozon_type_check(p_day date default null)
returns timestamptz language plpgsql security invoker set search_path=public as $$
declare codes text[]; token timestamptz; prev public.ozon_type_refresh%rowtype;
begin
 if not pg_try_advisory_xact_lock(hashtext('ozon:service:dictionary')) then return null; end if;
 insert into public.ozon_type_runs(run_id,day,breakdown)
 select d.active_run_id,d.day,(
   with lines as (
     select a.row_index,a.sku,coalesce(f->>'type_id',a.type_id) code,
       case when f is null or a.accrued_category='NON_ITEM' then a.amount else nullif(f#>>'{accrued,amount}','')::numeric end amount
     from public.ozon_finance_accruals a
     left join lateral (
       select * from jsonb_path_query(a.raw,'$.posting.products[*].delivery.services[*]')
       union all select * from jsonb_path_query(a.raw,'$.item_fees.fees[*].fees[*]')
       union all select a.raw->'non_item_fee' where a.raw#>>'{non_item_fee,type_id}' is not null
     ) fees(f) on true
     where a.account_key='main' and a.run_id=d.active_run_id and a.day=d.day
   ), totals as (
     select code,count(*) n,sum(amount) amount,count(*) filter(where sku is null) n_without_sku,
     sum(amount) filter(where sku is null) amount_without_sku
     from lines where code ~ '^[0-9]+$' group by code
   ) select coalesce(jsonb_agg(to_jsonb(totals)),'[]') from totals
 ) from public.ozon_finance_sync_days d where d.account_key='main'
 and (d.day=p_day or (p_day is null and d.day>=date '2026-12-01'))
 and not exists(select from public.ozon_type_runs s where s.run_id=d.active_run_id)
 on conflict do nothing;
 select array(select distinct z->>'code' from public.ozon_type_runs s
   join public.ozon_finance_sync_days d on d.account_key='main' and d.active_run_id=s.run_id
   cross join lateral jsonb_array_elements(s.breakdown) z
   where not exists(select from public.ozon_finance_types t where t.type_id=z->>'code'
     and coalesce(nullif(trim(t.description),''),nullif(trim(t.name),'')) is not null) order by 1) into codes;
 select * into prev from public.ozon_type_refresh where id for update;
 if found and codes <@ prev.wanted and
   ((prev.finished is null and prev.started>now()-interval '10 minutes')
     or (prev.finished at time zone 'Asia/Krasnoyarsk')::date=(now() at time zone 'Asia/Krasnoyarsk')::date)
 then return null; end if;
 token:=date_trunc('milliseconds',clock_timestamp());
 insert into public.ozon_type_refresh(started,wanted) values(token,codes)
 on conflict(id) do update set started=token,wanted=codes,finished=null;
 return token;
end $$;

create or replace function public.ozon_type_publish(p_token timestamptz,p_types jsonb)
returns int language plpgsql security invoker set search_path=public as $$
declare n int; old_types jsonb;
begin
 perform 1 from public.ozon_type_refresh where id and started=p_token and finished is null for update;
 if not found then return 0; end if;
 if jsonb_typeof(p_types) is distinct from 'array' or jsonb_array_length(p_types)=0 then raise exception 'Empty type dictionary'; end if;
 select jsonb_agg(to_jsonb(t) order by t.type_id) into old_types from public.ozon_finance_types t;
 insert into public.ozon_finance_types as t(type_id,name,description,synced_at)
 select type_id,nullif(trim(name),''),coalesce(nullif(trim(description),''),nullif(trim(name),'')),now()
 from jsonb_to_recordset(p_types) x(type_id text,name text,description text)
 where type_id ~ '^[0-9]+$' and coalesce(nullif(trim(name),''),nullif(trim(description),'')) is not null
 on conflict(type_id) do update set name=coalesce(excluded.name,t.name),description=excluded.description,synced_at=now();
 get diagnostics n=row_count;
 if n<>jsonb_array_length(p_types) then raise exception 'Invalid type dictionary'; end if;
 insert into public.ozon_type_history(received,previous,confirmed) values(p_token,old_types,p_types);
 update public.ozon_type_refresh set finished=now(),dictionary=p_types where id;
 return n;
end $$;
revoke all on function public.ozon_type_check(date),public.ozon_type_publish(timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.ozon_type_check(date),public.ozon_type_publish(timestamptz,jsonb) to service_role;

create or replace function public.ozon_reconciliation(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path=public as $$
 with cpc as (
 select c.*,r.original,r.reviewed_at,v.reason,v.missing_skus
 from public.ozon_cpc_comparison c left join public.ozon_cpc_review r using(day,campaign,seller)
 left join public.ozon_cpc_versions v on v.day=c.day and v.campaign=c.campaign and v.report_id=r.report_id
 where c.day between p_from and p_to
 ), service as (
 select x.code,sum(x.n) n,sum(x.amount) amount,sum(x.n_without_sku) n_without_sku,
 sum(x.amount_without_sku) amount_without_sku
 from public.ozon_finance_sync_days d join public.ozon_type_runs r on d.active_run_id=r.run_id
 cross join lateral jsonb_to_recordset(r.breakdown) x(code text,n int,amount numeric,n_without_sku int,amount_without_sku numeric)
 where d.account_key='main' and d.day between p_from and p_to group by x.code
 )
 select jsonb_build_object(
 'held',(select count(*) from (select distinct on(day,campaign) accepted from public.ozon_cpc_versions
    where day between p_from and p_to order by day,campaign,received_at desc) v where not accepted),
 'refreshed',(select finished from public.ozon_type_refresh),
 'pending_days',(select count(*) from public.ozon_finance_sync_days d where account_key='main' and day between p_from and p_to
   and not exists(select from public.ozon_type_runs r where r.run_id=d.active_run_id)),
 'services',(select coalesce(jsonb_agg(to_jsonb(service) order by code),'[]') from service),
 'cpc',(select jsonb_build_object('gross',sum(gross),'net',sum(net),'seller',sum(seller),
   'adjustment',sum(adjustment),'bonus',sum(bonus),'gap',round(sum(coalesce(net,0)-coalesce(seller,0)),2),
   'differences',coalesce(jsonb_agg(to_jsonb(cpc) order by day,campaign)
   filter(where gap<>0 or original is not null),'[]')) from cpc))
$$;
revoke all on function public.ozon_reconciliation(date,date) from public,anon,authenticated;
grant execute on function public.ozon_reconciliation(date,date) to service_role;
