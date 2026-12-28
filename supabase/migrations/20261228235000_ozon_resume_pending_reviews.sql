-- A published Seller allocation is not confirmation of the CPC refresh.
-- Keep the parent runnable if a review arrived while a worker was closing it.
create or replace function public.ozon_keep_review_open()
returns trigger language plpgsql security invoker set search_path=public as $$
begin
 if exists (
   select from public.ozon_finance_ad_campaign_tasks t
   where t.job_id=new.id and t.status<>'archived'
     and (t.status<>'complete' or t.metrics_ready is not true)
 ) then
   new.status:='running';
 end if;
 return new;
end $$;
revoke all on function public.ozon_keep_review_open() from public,anon,authenticated;
drop trigger if exists ozon_keep_review_open on public.ozon_finance_ad_sync_jobs;
create trigger ozon_keep_review_open before update of status on public.ozon_finance_ad_sync_jobs
 for each row when (new.account_key='main' and new.date_from=new.date_to and new.status='complete')
 execute function public.ozon_keep_review_open();

-- Only resume closed daily parents of already queued, still relevant reviews.
-- Do not reset the child, provider UUID, retry deadline, lease or accounting.
update public.ozon_finance_ad_sync_jobs j
 set status='running',rediscover=false,updated_at=clock_timestamp()
 where j.account_key='main' and j.status='complete' and j.date_from=j.date_to
 and j.date_from between date '2026-12-01' and date '2026-12-27'
 and exists (
   select from public.ozon_finance_ad_campaign_tasks t
   join public.ozon_cpc_review r on r.day=t.day and r.campaign=t.campaign_id
   join public.ozon_cpc_comparison c on c.day=r.day and c.campaign=r.campaign and c.seller=r.seller
   where t.job_id=j.id and t.day=j.date_from and t.date_to=t.day and t.status='pending'
     and r.reviewed_at is null and c.gap<>0
 );
