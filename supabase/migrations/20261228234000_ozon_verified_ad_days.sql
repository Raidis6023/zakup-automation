-- One source for the scheduler and its 28-day report. A cached Seller
-- allocation by itself cannot certify an unfinished campaign refresh.
create or replace view public.ozon_verified_ad_days with (security_invoker=true) as
select d.account_key,d.day from public.ozon_seller_ad_coverage d
where not exists (
 select 1 from public.ozon_finance_ad_campaign_tasks t
 join public.ozon_finance_ad_sync_jobs j on j.id=t.job_id
 where j.account_key=d.account_key and t.day<=d.day and t.date_to>=d.day
   and t.status<>'archived' and (t.status<>'complete' or t.metrics_ready is not true)
) and not exists (
 select 1 from public.ozon_cpc_comparison c
 where c.day=d.day and c.day>=date '2026-12-01' and c.campaign ~ '^[0-9]{4,20}$'
 and c.seller>0 and c.net>0 and c.gap<>0
 and not exists (
  select 1 from public.ozon_cpc_review r
   join public.ozon_cpc_versions v on v.day=r.day and v.campaign=r.campaign and v.report_id=r.report_id
   where r.day=c.day and r.campaign=c.campaign and r.seller=c.seller and r.reviewed_at is not null
     and v.accepted and v.seller=c.seller
 )
);
revoke all on public.ozon_verified_ad_days from public,anon,authenticated;
grant select on public.ozon_verified_ad_days to service_role;

-- The publisher archives disputed CSVs and preserves the last good weights.
-- Retry a rejected daily replacement through the normal isolated retry lane.
-- Do not replay a stale report or displace an already balanced projection.
create or replace function public.ozon_retry_held_cpc()
returns trigger language plpgsql security invoker set search_path=public as $$
declare rejection text; attempts int; after_minutes int;
begin
 if new.day is distinct from new.date_to or old.status<>'requested' or old.report_uuid is null then return new; end if;
 select v.reason into rejection from public.ozon_cpc_versions v
 join public.ozon_cpc_comparison c using(day,campaign)
 where v.day=new.day and v.campaign=new.campaign_id and v.report_id=old.report_uuid
 and not v.accepted and v.reason in ('CSV_TOTAL','EMPTY','UNVERIFIED_REMOVAL')
 and c.seller>0 and c.gap<>0 and v.seller=c.seller;
 if not found then return new; end if;
 update public.ozon_cpc_review r set reviewed_at=null,report_id=null
 where r.day=new.day and r.campaign=new.campaign_id and r.report_id=old.report_uuid;
 select count(*) into attempts from public.ozon_cpc_versions v
 where v.day=new.day and v.campaign=new.campaign_id and not accepted;
 after_minutes:=case attempts when 1 then 15 when 2 then 60 when 3 then 180 else 1440 end;
 new.status:='failed';new.metrics_ready:=false;new.report_uuid:=null;
 new.last_error:='PANDA_OZON_REPORT_RETRY_V1:'||jsonb_build_object(
   'uuid',old.report_uuid,'reason',rejection,'count',attempts,
   'retryAt',clock_timestamp()+make_interval(mins=>after_minutes))::text;
 return new;
end $$;
revoke all on function public.ozon_retry_held_cpc() from public,anon,authenticated;
create or replace trigger ozon_retry_held_cpc before update of status on public.ozon_finance_ad_campaign_tasks
 for each row when (new.status='complete') execute function public.ozon_retry_held_cpc();

-- Resume disputed daily versions already held before this release.
-- A newer accepted report, active UUID or obsolete Seller revision wins.
with reopened as (
 update public.ozon_finance_ad_campaign_tasks t
 set status='pending',metrics_ready=false,report_uuid=null,
     last_error='CPC_RECHECK',updated_at=clock_timestamp()
 from public.ozon_cpc_review r join public.ozon_cpc_versions v
   on v.day=r.day and v.campaign=r.campaign and v.report_id=r.report_id
 join public.ozon_cpc_comparison c on c.day=v.day and c.campaign=v.campaign and c.seller=r.seller
 join public.ozon_finance_ad_sync_jobs j on j.account_key='main' and j.date_from=c.day and j.date_to=c.day
 where t.job_id=j.id and t.day=c.day and t.date_to=c.day and t.campaign_id=c.campaign
   and t.status='complete' and t.report_uuid=r.report_id and c.seller>0 and c.gap<>0
   and not v.accepted and v.reason in ('CSV_TOTAL','EMPTY','UNVERIFIED_REMOVAL')
   and not exists(select from public.ozon_cpc_versions newer where newer.day=v.day
                  and newer.campaign=v.campaign and newer.received_at>v.received_at)
 returning t.day,t.campaign_id,r.report_id
)
update public.ozon_cpc_review r set reviewed_at=null,report_id=null from reopened x
 where r.day=x.day and r.campaign=x.campaign_id and r.report_id=x.report_id;

-- Older cached jobs could be closed while a child still had work.
-- Reopen only the parent, preserving each UUID and individual cooldown.
update public.ozon_finance_ad_sync_jobs j
 set status='running',updated_at=clock_timestamp()
 where j.account_key='main' and j.status='complete'
 and exists(select from public.ozon_finance_ad_campaign_tasks t
   where t.job_id=j.id and t.status<>'archived'
   and (t.status<>'complete' or t.metrics_ready is not true));
