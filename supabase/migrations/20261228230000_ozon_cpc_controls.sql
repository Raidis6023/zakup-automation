-- Keep every conflicting provider control in history without updating live weights.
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
       when exists(
        select from jsonb_array_elements(items) i where i->'control'->>'match'='false'
       ) then 'CSV_TOTAL'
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

create or replace function public.ozon_reconciliation(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path=public as $$
 with cpc as (
 select c.*,r.original,r.reviewed_at,v.reason,v.missing_skus,
 (select row_data->'control' from jsonb_array_elements(v.reported_rows) row_data
    where row_data ? 'control' limit 1) as report_control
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

-- Read existing finished reports again, never cancel a live request or post a new charge.
do $$
declare t public.ozon_finance_ad_campaign_tasks%rowtype; retry jsonb;
begin
 perform pg_advisory_xact_lock(hashtext('ozon:review:cpc'));
 for t in select a.* from public.ozon_finance_ad_campaign_tasks a
 join public.ozon_finance_ad_sync_jobs j on j.id=a.job_id
 where j.account_key='main' and a.status='failed' and a.report_uuid is null
 and a.day=a.date_to and a.last_error like 'PANDA_OZON_REPORT_RETRY_V1:%'
 and exists(select from public.ozon_cpc_review r where r.day=a.day
   and r.campaign=a.campaign_id and r.reviewed_at is null)
 for update of a
 loop
   begin
     retry:=substr(t.last_error,length('PANDA_OZON_REPORT_RETRY_V1:')+1)::jsonb;
   exception when invalid_text_representation then continue; end;
   if retry->>'reason' in ('CSV_INVALID','CSV_NO_SKU')
     and retry->>'uuid' ~ '^[a-zA-Z0-9_-]{8,100}$'
     and not exists(select from public.ozon_cpc_versions where day=t.day
       and campaign=t.campaign_id and report_id=retry->>'uuid') then
     insert into public.ozon_ad_replay_history(task_id,finished_at,snapshot)
     values(t.id,t.updated_at,to_jsonb(t)) on conflict do nothing;
     update public.ozon_finance_ad_campaign_tasks set status='requested',report_uuid=retry->>'uuid',
       updated_at=clock_timestamp() where id=t.id;
   end if;
 end loop;
end $$;
