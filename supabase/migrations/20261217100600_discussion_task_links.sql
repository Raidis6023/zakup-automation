begin;
create index workspace_task_topic_links on public.workspace_tasks(related_path) where related_path is not null;

-- A department may see a task, but never gains membership via the backlink.
create function panda_messenger.guard_topic_task() returns trigger language plpgsql security definer set search_path='' as $$
declare tid uuid; actor uuid;
begin
  if new.related_path like '/messenger?chat=%&topic=%' then
    if tg_op='UPDATE' and new.assignee_id is not distinct from old.assignee_id and new.related_path is not distinct from old.related_path
      then return new; end if;
    actor:=public.workspace_chat_actor();
    select topic into tid from panda_messenger.topic_members
      where uid=actor and '/messenger?chat='||chat||'&topic='||topic=new.related_path for key share;
    if tid is null or not exists(select from panda_messenger.topic_members
        where topic=tid and uid=new.assignee_id for key share)
      then raise exception 'Выберите исполнителя из участников обсуждения' using errcode='42501'; end if;
    if new.repeat_days>0 then raise exception 'Задача из обсуждения не может повторяться'; end if;
  end if;
  return new;
end $$;
revoke all on function panda_messenger.guard_topic_task() from public,anon,authenticated;
create trigger guard_topic_task before insert or update of related_path,assignee_id on public.workspace_tasks
  for each row execute function panda_messenger.guard_topic_task();

create function public.workspace_discussion_tasks(p_topic uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=public.workspace_chat_actor();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'number',w.task_number,
    'status',case when w.cancelled_at is not null then 'cancelled' else coalesce(w.phase,w.status::text) end)
    order by w.task_number) from panda_messenger.topic_members m
    join public.workspace_tasks w on w.related_path='/messenger?chat='||m.chat||'&topic='||m.topic
    where m.uid=actor and m.topic=p_topic and panda_tasks.allowed(w,actor,'work') and (w.cancelled_at is null or w.crm_cancelled)),'[]');
end $$;
revoke all on function public.workspace_discussion_tasks(uuid) from public,anon;
grant execute on function public.workspace_discussion_tasks(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
