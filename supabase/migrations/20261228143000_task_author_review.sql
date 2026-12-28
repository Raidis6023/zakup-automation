begin;
-- Enforce the same transition for the CRM, older home actions and admin inbox.
-- Acceptance is based on the locked pre-update phase, before it is cleared.
create or replace function panda_tasks.guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if old.status='not_started' and new.status='in_progress' and old.assignee_id is not null
   and old.assignee_id is distinct from new.taken_by then raise exception 'Назначен другой исполнитель'; end if;
 if new.status='completed' and old.status<>'completed' then
   if old.phase='paused' then raise exception 'Сначала возобновите работу'; end if;
   if old.status<>'in_progress' or old.cancelled_at is not null or auth.uid() is distinct from old.created_by
      or (old.phase is distinct from 'review' and old.taken_by is distinct from old.created_by) then
     raise exception 'Передайте задачу на проверку. Завершить её может только постановщик' using errcode='42501';
   end if;
   new.phase:=null;
 end if;
 return new;
end $$;
commit;
