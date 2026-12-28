-- Retry only missing December breakdowns. No changes to the Seller ledger.
do $$
declare gaps jsonb;
begin
 with charges as (
   select * from jsonb_to_recordset(public.ozon_seller_campaigns('2026-12-01','2026-12-27')->'charges')
     c(day date,type_id text,campaign text,valid boolean,cents bigint,items jsonb)
   where valid and cents<>0 and campaign ~ '^[0-9]{4,20}$'
 ), missing as (
   select day,campaign from charges where type_id='41' and items='[]'::jsonb
   union
   select d.day,'CPO_SELECTED' from public.ozon_cpo_days('2026-12-01','2026-12-27') d
   where (select count(*) from charges c where c.day=d.day and c.type_id='54')=1
   and d.billed is distinct from (
     select (select round(sum((item->>'expense')::numeric),2) from jsonb_array_elements(s.items) item)
     from public.ozon_cpo_snapshots s where s.account_key='main' and s.day=d.day
     order by s.received_at desc,s.report_id desc limit 1)
 )
 select coalesce(jsonb_agg(to_jsonb(m)),'[]') into gaps from missing m;

 insert into public.ozon_finance_ad_sync_jobs(account_key,date_from,date_to,status)
 select distinct 'main',day,day,'pending' from jsonb_to_recordset(gaps) g(day date,campaign text)
 on conflict(account_key,date_from,date_to) do nothing;

 with wanted as (
   select j.id job_id,g.day,g.campaign from jsonb_to_recordset(gaps) g(day date,campaign text)
   join public.ozon_finance_ad_sync_jobs j on j.account_key='main' and j.date_from=g.day and j.date_to=g.day
 ), saved as (
   insert into public.ozon_ad_replay_history(task_id,finished_at,snapshot)
   select t.id,t.updated_at,to_jsonb(t) from wanted w join public.ozon_finance_ad_campaign_tasks t
     on t.job_id=w.job_id and t.campaign_id=w.campaign and t.day=w.day and t.date_to=w.day
   where (t.status='failed' and t.campaign_id='CPO_SELECTED' and t.report_uuid is null
     and t.last_error like 'PANDA_OZON_REPORT_RETRY_V1:%"reason":"CPO_HEADER"%')
     or t.status='complete'
   on conflict do nothing returning task_id,finished_at
 ), queued as (
   insert into public.ozon_finance_ad_campaign_tasks as t(job_id,campaign_id,day,date_to,status)
   select job_id,campaign,day,day,'pending' from wanted
   on conflict(job_id,campaign_id,day) do update set status='pending',metrics_ready=false,
     report_uuid=null,last_error=null,updated_at=now()
   where exists(select 1 from saved s where s.task_id=t.id and s.finished_at=t.updated_at)
   returning job_id
 )
 update public.ozon_finance_ad_sync_jobs set status='pending',rediscover=false,last_error=null,updated_at=now()
 where id in (select job_id from queued) and status in ('complete','failed','running','pending');
end $$;
