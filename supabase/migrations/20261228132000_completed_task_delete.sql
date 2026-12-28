begin;
-- Keep the completed record, history and recurrence chain. Do not generate a
-- cancellation event. The same visibility predicate guards files and discussions.
alter table public.workspace_tasks add column if not exists deleted_at timestamptz;

do $migration$
declare
  visibility text := pg_get_functiondef('panda_tasks.allowed(public.workspace_tasks,uuid,text)'::regprocedure);
  runner text := pg_get_functiondef('panda_tasks.run(text,text,jsonb)'::regprocedure);
  anchor constant text := $a$   if op='activity' then$a$;
begin
  if strpos(visibility,'t.deleted_at is null')=0 then
    if strpos(visibility,'select exists(select 1 from public.app_user_access')=0 then
      raise exception 'Unexpected task visibility definition';
    end if;
    execute replace(visibility,'select exists(select 1 from public.app_user_access',
      'select t.deleted_at is null and exists(select 1 from public.app_user_access');
  end if;
  if strpos(runner,'delete_completed')=0 then
    if strpos(runner,anchor)=0 or strpos(runner,'where w.id=tid for update;')=0
      or strpos(runner,'not panda_tasks.allowed(t,uid,mode)')=0 then
      raise exception 'Unexpected task action definition';
    end if;
    execute replace(runner,anchor,$action$   if op='delete_completed' then
     if t.created_by is distinct from uid or t.status is distinct from 'completed'
       or t.cancelled_at is not null or t.phase is not null or t.deleted_at is not null then
       raise exception 'Удалить завершённую задачу может только постановщик' using errcode='42501';
     end if;
     if (payload->>'version')::timestamptz is distinct from t.updated_at then
       raise exception 'Задача изменилась. Обновите данные';
     end if;
     update public.workspace_tasks set deleted_at=now(),updated_at=clock_timestamp() where id=tid;
     return jsonb_build_object('id',tid);
   end if;
$action$||anchor);
  end if;
end $migration$;
commit;
