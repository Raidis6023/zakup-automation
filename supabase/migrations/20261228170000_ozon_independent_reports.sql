-- An archived task retains its original ID, snapshot and failure evidence.
-- No Seller entry, SKU history, report or live UUID is removed.
alter table public.ozon_finance_ad_campaign_tasks
 drop constraint if exists ozon_finance_ad_campaign_tasks_status_check,
 add constraint ozon_finance_ad_campaign_tasks_status_check
 check(status in ('pending','requested','complete','failed','archived'));

create or replace function public.ozon_auto_ad_stats(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path=public as $$
 select jsonb_build_object('total',count(*),'ready',count(*) filter(where t.status='complete' and t.metrics_ready),
 'orders',coalesce((select jsonb_agg(jsonb_build_object('day',d.day,'billed',d.billed,'rows',coalesce(q.items,'[]'::jsonb)))
 from public.ozon_cpo_days(p_from,p_to) d left join lateral (
  select s.items from public.ozon_cpo_snapshots s where s.account_key='main' and s.day=d.day
  order by s.received_at desc,s.report_id desc limit 1
 ) q on true),'[]'::jsonb))
 from public.ozon_finance_ad_campaign_tasks t join public.ozon_finance_ad_sync_jobs j on j.id=t.job_id
 where j.account_key='main' and t.day<=p_to and t.date_to>=p_from and t.status <> 'archived'
$$;

-- Log failures at the task boundary. A subsequent successful report in the
-- same scheduler call must not overwrite the diagnostic for this campaign.
create or replace function public.ozon_ad_task_event()
returns trigger language plpgsql security invoker set search_path=public as $$
declare info jsonb := '{}'; ids text[]; reason text; method text;
begin
 if new.status='pending' then
   -- Wake only the parent. The provider lease and individual retry timestamps stay intact.
   update public.ozon_finance_ad_sync_jobs
    set status='pending',last_error=null,updated_at=now()
    where id=new.job_id and account_key='main'
      and (status in ('failed','complete') or last_error like 'PANDA_OZON_REPORT_WAIT:%');
   return new;
 end if;
 if new.status not in ('failed','archived') then return new; end if;
 if new.status='archived' then
   insert into public.ozon_ad_replay_history(task_id,finished_at,snapshot)
    values(old.id,old.updated_at,to_jsonb(old)) on conflict do nothing;
 end if;
 if new.last_error like 'PANDA_OZON_REPORT_RETRY_V1:%' then
   begin
    info:=substr(new.last_error,length('PANDA_OZON_REPORT_RETRY_V1:')+1)::jsonb;
   exception when invalid_text_representation then info:='{}'; end;
 end if;
 if new.campaign_id='CPO_SELECTED' then
   select array_agg(distinct btrim(a.unit_number)) into ids
    from public.ozon_finance_sync_days d join public.ozon_finance_accruals a
     on a.account_key=d.account_key and a.day=d.day and a.run_id=d.active_run_id
    where d.account_key='main' and d.day=new.day and a.type_id='54'
     and btrim(a.unit_number) ~ '^[0-9]{4,20}$';
 else ids:=array[new.campaign_id]; end if;
 reason:=case when info->>'reason' ~ '^[A-Z0-9_]{1,60}$' then info->>'reason' end;
 method:=case when reason='NO_SELLER_CPC' then 'Seller reconciliation'
   when reason='CREATE_HTTP_400' then
   case when new.campaign_id='CPO_SELECTED' then 'POST /api/client/statistic/orders/generate'
    else 'POST /api/client/statistics' end
   when reason like 'AD_STATUS%' or reason in ('NOT_FOUND','ERROR','FAILED','TIMEOUT','CANCEL')
    then 'GET /api/client/statistics/{UUID}'
   when reason is not null then 'GET /api/client/statistics/report' end;
 insert into public.app_audit_events(module,action,result,object_type,object_id,title,details)
 values('system','ozon_ad_task',case when new.status='failed' then 'warning' else 'success' end,
   'system_route','/api/agents/ozon-finance-ads',
   'Реклама Ozon · '||new.day||' · '||coalesce(array_to_string(ids,', '),new.campaign_id)||
   case when new.status='archived' then ' · архив' else ' · повтор' end,
   jsonb_build_object('campaign_ids',ids,'task_id',new.id,'report_from',new.day,'report_to',new.date_to,
    'report_kind',case when new.campaign_id='CPO_SELECTED' then 'CPO' else 'CPC' end,
    'state',new.status,'provider_path',method,'reason',reason,
    'retry_at',case when new.status='failed' then info->>'retryAt' end));
 return new;
end $$;
revoke all on function public.ozon_ad_task_event() from public,anon,authenticated;
drop trigger if exists ozon_ad_task_event on public.ozon_finance_ad_campaign_tasks;
create trigger ozon_ad_task_event after insert or update of status on public.ozon_finance_ad_campaign_tasks
 for each row execute function public.ozon_ad_task_event();

create or replace function public.ozon_requeue_missing_promotions(p_today date)
returns table(day date) language plpgsql security invoker set search_path=public as $$
#variable_conflict use_column
declare missing jsonb;
begin
 -- Reconcile only exact daily windows. Missing evidence alone never invalidates a report.
 update public.ozon_finance_ad_campaign_tasks t set status='archived',updated_at=now()
 from public.ozon_finance_ad_sync_jobs j, public.ozon_finance_sync_days d
 where t.job_id=j.id and j.account_key='main' and d.account_key=j.account_key
   and d.day=t.day and t.day=t.date_to and j.date_from=t.day and j.date_to=t.day and t.day<p_today
   and t.status in ('failed','pending') and t.report_uuid is null and t.rows_saved=0
   and t.campaign_id ~ '^[0-9]{4,20}$'
   and not exists(select 1 from public.ozon_campaign_sku_history h where h.account_key=j.account_key
       and h.day=t.day and h.campaign_id=t.campaign_id)
   and not exists(select 1 from public.ozon_finance_accruals a where a.account_key=d.account_key
       and a.run_id=d.active_run_id and a.day=t.day and a.type_id='41' and btrim(a.unit_number)=t.campaign_id)
   and exists(select 1 from public.ozon_finance_accruals a where a.account_key=d.account_key
       and a.run_id=d.active_run_id and a.day=t.day and a.amount<>0 and (
         (a.type_id='54' and btrim(a.unit_number)=t.campaign_id)
         or (a.type_id='41' and t.status='failed' and (t.last_error like '%"reason":"CREATE_HTTP_400"%' or t.last_error like '%"reason":"NO_SELLER_CPC"%')
             and t.day<p_today-1)));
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
 join public.ozon_finance_sync_days d on d.account_key=j.account_key and d.day=t.day
 where (t.status='complete' and (t.updated_at<now()-interval '48 hours' or d.synced_at>t.updated_at))
    or (t.status='failed' and t.report_uuid is null and t.last_error like '%"reason":"NO_SELLER_CPC"%')
 on conflict do nothing;
 with added as (
 insert into public.ozon_finance_ad_campaign_tasks(job_id,campaign_id,day,date_to,status)
 select j.id,g.campaign,g.day,g.day,'pending'
 from jsonb_to_recordset(missing) g(day date,campaign text)
 join public.ozon_finance_ad_sync_jobs j on j.account_key='main' and j.date_from=g.day and j.date_to=g.day
 where g.campaign ~ '^[0-9]{4,20}$|^CPO_SELECTED$'
 on conflict(job_id,campaign_id,day) do update set status='pending',metrics_ready=false,
 report_uuid=null,last_error=null,updated_at=now()
 where ozon_finance_ad_campaign_tasks.status='archived' or
 (ozon_finance_ad_campaign_tasks.status in ('complete','failed')
 and exists(select 1 from public.ozon_ad_replay_history h
 where h.task_id=ozon_finance_ad_campaign_tasks.id and h.finished_at=ozon_finance_ad_campaign_tasks.updated_at))
 returning job_id
 )
 update public.ozon_finance_ad_sync_jobs j set status='pending',rediscover=false,updated_at=now(),last_error=null
 where j.id in (select job_id from added) and j.status='complete';
 -- A legacy wait is valid only if absolutely no sibling can run.
 update public.ozon_finance_ad_sync_jobs j set status='pending',last_error=null,updated_at=now()
 where j.account_key='main' and j.last_error like 'PANDA_OZON_REPORT_WAIT:%'
   and (exists(select 1 from public.ozon_finance_ad_campaign_tasks t where t.job_id=j.id and t.status='pending')
     or (exists(select 1 from public.ozon_finance_ad_campaign_tasks t where t.job_id=j.id and t.status='archived')
         and not exists(select 1 from public.ozon_finance_ad_campaign_tasks t where t.job_id=j.id and t.status in ('failed','requested'))));
 return query select distinct g.day from jsonb_to_recordset(missing) g(day date,campaign text);
end $$;
revoke all on function public.ozon_requeue_missing_promotions(date) from public,anon,authenticated;
grant execute on function public.ozon_requeue_missing_promotions(date) to service_role;
-- Re-evaluate existing waits once. Only provider reports can settle the expense.
do $$ begin perform public.ozon_requeue_missing_promotions((now() at time zone 'Asia/Krasnoyarsk')::date); end $$;
