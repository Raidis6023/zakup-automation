begin;
-- Keep existing rows, including old dismissals (they become the archive).
alter table public.app_notifications
 add column wake_at timestamptz, add column actor uuid,
 add column task_ref uuid, add column market text, add column revision text,
 add column requires_action boolean not null default false,
 add column pushed_at timestamptz default now();
alter table public.app_notifications alter column pushed_at drop default;
create index app_notices_by_user on public.app_notifications(recipient_id,created_at desc,id);
create index app_notices_delivery on public.app_notifications(created_at) where pushed_at is null;
create index app_notices_tasks on public.app_notifications(task_ref) where requires_action;
create table public.notification_preferences(
 user_id uuid primary key references public.app_profiles(id) on delete cascade,
 settings jsonb not null, updated_at timestamptz not null default now()
);
create table public.notification_devices(
 endpoint text primary key, user_id uuid not null references public.app_profiles(id) on delete cascade,
 keys jsonb not null, subscribed_at timestamptz not null default now()
);
alter table public.notification_preferences enable row level security;
alter table public.notification_devices enable row level security;
revoke all on public.notification_preferences,public.notification_devices from public,anon,authenticated;
grant select,insert,update,delete on public.notification_preferences,public.notification_devices to service_role;
grant select,insert,update on public.app_notifications to service_role;
-- Visibility is now checked against the current work_role_access at the API boundary.
revoke execute on function public.app_notifications_snapshot(integer),public.app_notification_action(uuid,text) from authenticated,anon,public;

create function public.panda_publish_notices(batch jsonb) returns void language sql set search_path='' as $$
 insert into public.app_notifications as n(recipient_id,kind,category,severity,title,body,href,dedupe_key,market,revision,requires_action,read_at)
 select x.uid,x.kind,x.category,x.severity,x.title,x.body,x.href,x.token,x.market,x.rev,x.action,case when x.kind in ('progress','success') then now() end
 from jsonb_to_recordset(batch) x(uid uuid,kind text,category text,severity text,title text,body text,href text,token text,market text,rev text,action boolean)
 on conflict(recipient_id,dedupe_key) do update set
  title=excluded.title, body=excluded.body,kind=excluded.kind,revision=excluded.revision,
  category=excluded.category,href=excluded.href,severity=excluded.severity,requires_action=excluded.requires_action,
  created_at=case when n.revision is distinct from excluded.revision then now() else n.created_at end,
  read_at=case when excluded.kind in ('success','progress') then now() when n.revision is distinct from excluded.revision then null else n.read_at end,
  pushed_at=case when n.revision is distinct from excluded.revision then null else n.pushed_at end,
  dismissed_at=case when n.revision is distinct from excluded.revision then null else n.dismissed_at end,
  wake_at=case when n.revision is distinct from excluded.revision then null else n.wake_at end
 where (n.revision,n.body,n.title,n.requires_action) is distinct from (excluded.revision,excluded.body,excluded.title,excluded.requires_action)
$$;
revoke all on function public.panda_publish_notices(jsonb) from public,anon,authenticated;
grant execute on function public.panda_publish_notices(jsonb) to service_role;

create or replace function public.app_track_sync()
returns trigger language plpgsql security definer set search_path=''
as $fn$
begin
  if tg_op='INSERT' or old.status is distinct from new.status then
    insert into public.app_audit_events(module,action,result,object_type,object_id,title,new_data)
    values('sync','sync_state',case when new.status in ('failed','error') then 'error'
           when new.status ilike '%partial%' then 'warning' else 'success' end,
      'marketplace_sync',new.id::text,
      'Обновление синхронизации '||coalesce(new.marketplace,'маркетплейса'),
      jsonb_build_object('status',new.status,'failed_step',new.failed_step));
  end if;
  return new;
end;
$fn$;
-- Keep open access requests in the feed, even after an old bulk dismissal.
create function public.panda_pending_access() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.kind='access_request' then new.requires_action:=true; end if;
 if new.kind in ('chat_thread','access_decision') then new.actor:=auth.uid(); end if;
 return new;
end $$;
create trigger panda_pending_access before insert on public.app_notifications for each row execute function public.panda_pending_access();

create function public.panda_resolve_access() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' or new.status<>'pending' then
 update public.app_notifications set requires_action=false,read_at=coalesce(read_at,now()),body='Рассмотрение заявки завершено',title='Заявка закрыта'
 where dedupe_key='access:request:'||old.id;
 end if;
 return null;
end $$;
create trigger panda_resolve_access after update of status or delete on public.app_access_requests for each row execute function public.panda_resolve_access();
update public.app_notifications n set requires_action=true,dismissed_at=null
 from public.app_access_requests a where n.dedupe_key='access:request:'||a.id and a.status='pending';

-- Preserve the audit triggers. CRM is the sole publisher for assigned tasks.

create function public.panda_role_name(r text) returns text language sql immutable set search_path='' as $$
 select case r when 'procurement' then 'Менеджер по логистике' when 'analyst' then 'Аналитик' when 'ved' then 'Менеджер ВЭД'
 when 'marketing' then 'Маркетинг' when 'category_manager' then 'Категорийный менеджер' when 'manager' then 'Руководитель'
 when 'admin' then 'Администратор' when 'senior_admin' then 'Старший администратор' else 'Без роли' end
$$;
create or replace function public.app_track_user_access()
returns trigger language plpgsql security definer set search_path=''
as $fn$
declare v_id uuid; who uuid:=coalesce(auth.uid(),case when nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'='service_role' then nullif(current_setting('request.headers',true)::jsonb->>'x-work-actor','')::uuid end);
begin
  v_id:=coalesce(new.user_id,old.user_id);
  if tg_op='INSERT' or tg_op='DELETE' or
     old.system_role is distinct from new.system_role or
     old.admin_level is distinct from new.admin_level or
     old.is_blocked is distinct from new.is_blocked or
     old.category_marketplace is distinct from new.category_marketplace then
    insert into public.app_audit_events(module,action,actor_id,object_type,object_id,title,old_data,new_data)
    values('admin',lower(tg_op),who,'employee',v_id::text,
      case when tg_op='INSERT' then 'Сотрудник добавлен'
           when tg_op='DELETE' then 'Сотрудник удалён'
           else 'Изменены права или статус сотрудника' end,
      case when tg_op='INSERT' then null else jsonb_build_object('role',old.system_role,'admin_level',old.admin_level,'blocked',old.is_blocked,'marketplace',old.category_marketplace) end,
      case when tg_op='DELETE' then null else jsonb_build_object('role',new.system_role,'admin_level',new.admin_level,'blocked',new.is_blocked,'marketplace',new.category_marketplace) end);
    if tg_op='UPDATE' and who is distinct from v_id then
      insert into public.app_notifications(recipient_id,kind,category,severity,title,body,href,dedupe_key,actor)
      values(v_id,'access_changed','admin',case when new.is_blocked then 'warning' else 'info' end,
        'Изменены права доступа',
        concat_ws(' · ',(select concat_ws(' ',first_name,last_name) from public.app_profiles where id=v_id),
          case when old.system_role is distinct from new.system_role then public.panda_role_name(old.system_role)||' → '||public.panda_role_name(new.system_role) end,
          case when old.category_marketplace is distinct from new.category_marketplace then coalesce(old.category_marketplace,'—')||' → '||coalesce(new.category_marketplace,'—') end,
          case when old.admin_level is distinct from new.admin_level then public.panda_role_name(old.admin_level)||' → '||public.panda_role_name(new.admin_level) end,
          case when old.is_blocked is distinct from new.is_blocked then case when new.is_blocked then 'Доступ закрыт' else 'Доступ восстановлен' end end),
        '/profile','access:'||v_id||':'||clock_timestamp(),who);
    end if;
  end if;
  return case when tg_op='DELETE' then old else new end;
end;
$fn$;
create or replace function panda_tasks.notify(t public.workspace_tasks, recipient uuid, heading text, token text)
returns void language plpgsql set search_path='' as $$
declare route text;
begin
 if recipient is null then return; end if;
 route:=case when panda_tasks.allowed(t,recipient,'work') then '/tasks'
             when panda_tasks.allowed(t,recipient,'admin') then '/admin/tasks' end;
 if route is null then return; end if;
 insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key,actor,task_ref,requires_action,severity)
 values(recipient,case heading when 'Вам назначена задача' then 'assign' when 'Новая задача для отдела' then 'department'
   when 'Задача взята в работу' then 'take' when 'Задача завершена' then 'complete'
   when 'Задача отменена' then 'cancel' when 'Передано на проверку' then 'review'
   when 'Возврат на доработку' then 'redo' when 'Срок задачи истёк' then 'late'
   when 'Срок задачи приближается' then 'due' when 'Новый комментарий' then 'comment'
   when 'Вас упомянули в задаче' then 'mention' when 'Изменён исполнитель' then 'assign'
   else case when heading like 'Изменён срок%' then 'deadline' else 'task' end end,
   'tasks',heading,'№'||t.task_number||' · '||left(t.title,150),route||'?task='||t.id,
   'crm:'||t.id||':'||token,auth.uid(),t.id,
   (heading='Передано на проверку' and recipient=t.created_by) or
   (heading in ('Вам назначена задача','Изменён исполнитель','Возврат на доработку','Срок задачи истёк') and recipient is not distinct from t.assignee_id),
   case when t.urgency='critical' or heading='Срок задачи истёк' then 'critical' when t.urgency='urgent' then 'warning' else 'info' end)
 on conflict(recipient_id,dedupe_key) do nothing;
end $$;
create or replace function public.app_track_task()
returns trigger language plpgsql security definer set search_path=''
as $fn$
declare
  v_kind text;
  v_title text;
  v_user uuid;
  v_task uuid;
begin
  v_task:=coalesce(new.id,old.id);
  if tg_op='INSERT' or tg_op='DELETE' or
     old.status is distinct from new.status or old.cancelled_at is distinct from new.cancelled_at or
     old.title is distinct from new.title or old.urgency is distinct from new.urgency or
     old.comment is distinct from new.comment then
    insert into public.app_audit_events(module,action,actor_id,object_type,object_id,title,old_data,new_data,details)
    values('tasks',lower(tg_op),auth.uid(),'task',v_task::text,
      case when tg_op='INSERT' then 'Задача поставлена'
           when tg_op='DELETE' then 'Задача удалена'
           when new.cancelled_at is not null and old.cancelled_at is null then 'Задача отменена'
           when new.status='completed' and old.status is distinct from new.status then 'Задача завершена'
           when new.status='in_progress' and old.status is distinct from new.status then 'Задача взята в работу'
           else 'Задача изменена' end,
      case when tg_op='INSERT' then null else jsonb_build_object('status',old.status,'urgency',old.urgency,'cancelled',old.cancelled_at is not null) end,
      case when tg_op='DELETE' then null else jsonb_build_object('status',new.status,'urgency',new.urgency,'cancelled',new.cancelled_at is not null) end,
      jsonb_build_object('target_department',coalesce(new.target_department,old.target_department),'created_by',coalesce(new.created_by,old.created_by)));
  end if;
  if tg_op='INSERT' and new.assignee_id is null then
    for v_user in select user_id from public.app_user_access a where a.user_id<>new.created_by
      and panda_tasks.member(a.user_id,new.target_department) loop
      perform panda_tasks.notify(new,v_user,'Новая задача для отдела','dept');
    end loop;
  end if;
  return case when tg_op='DELETE' then old else new end;
end;
$fn$;


-- Keep approvals pinned until the actual transition, independent of read state.
create function panda_tasks.settle_notices() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.app_notifications set requires_action=false
 where task_ref=old.id and requires_action and (
  tg_op='DELETE' or new.cancelled_at is not null or new.status='completed'
  or (kind='review' and new.phase is distinct from 'review')
  or (kind='assign' and (new.status<>'not_started' or recipient_id is distinct from new.assignee_id))
  or (kind='redo' and (new.phase='review' or recipient_id is distinct from new.assignee_id))
  or (kind='late' and (new.due_at is distinct from old.due_at or recipient_id is distinct from new.assignee_id)));
 return null;
end $$;
create trigger crm_settle_notices after update or delete on public.workspace_tasks
 for each row execute function panda_tasks.settle_notices();

create function public.panda_notice_tick() returns void language plpgsql security definer set search_path='' as $$
declare t public.workspace_tasks; dest uuid; overdue boolean;
begin
 if not pg_try_advisory_xact_lock(2812202616) then return; end if;
 update public.app_notifications set wake_at=null,read_at=null,pushed_at=null,created_at=now()
 where wake_at<=now() and dismissed_at is null;
 insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key)
 select a.user_id,'access_request','admin','Новая заявка на доступ','Поступила заявка на регистрацию',
 '/admin/users','access:request:'||r.id
 from public.app_user_access a cross join public.app_access_requests r
 where not a.is_blocked and a.admin_level in ('admin','senior_admin') and r.status='pending'
 on conflict(recipient_id,dedupe_key) do nothing;
 perform public.app_emit_due_reminders();
 for t in select * from public.workspace_tasks where cancelled_at is null and status<>'completed'
    and due_at<=now()+make_interval(mins=>coalesce(remind_minutes,0)) loop
  overdue:=t.due_at<=now();
  for dest in select distinct u from (
    select unnest(array[t.created_by,t.assignee_id]||t.helpers||t.followers) u
    union all select a.user_id from public.app_user_access a where t.assignee_id is null and panda_tasks.member(a.user_id,t.target_department)
   ) people where u is not null loop
   perform panda_tasks.notify(t,dest,case when overdue then 'Срок задачи истёк' else 'Срок задачи приближается' end,
    case when overdue then 'late:' else 'due:' end||extract(epoch from t.due_at)::text);
  end loop;
 end loop;
end $$;
revoke all on function public.panda_notice_tick() from public,anon,authenticated;
grant execute on function public.panda_notice_tick() to service_role;

create or replace function public.workspace_messenger_unread()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object('user_id', actor, 'chats', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', coalesce(c.title, peer.name, 'Сотрудник'), 'count', unread.total,
      'group',c.direct_key is null,'latest', unread.latest, 'muted', m.muted
    ) order by unread.latest desc)
    from public.workspace_chat_members m join public.workspace_chats c on c.id = m.chat_id
    cross join lateral (
      select count(*) as total, max(id) as latest from panda_messenger.visible_messages
      where chat_id = m.chat_id and id > m.last_read and sender_id is distinct from actor
    ) unread
    left join lateral (
      select nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') as name
      from public.workspace_chat_members other join public.app_profiles p on p.id = other.user_id
      where other.chat_id = c.id and other.user_id <> actor limit 1
    ) peer on c.direct_key is not null
    where m.user_id = actor and unread.total > 0
  ), '[]'::jsonb));
end;
$$;

-- The deferred trigger sees the final structured @mentions written by the sender transaction.
create function panda_messenger.deliver_notice() returns trigger language plpgsql security definer set search_path='' as $$
declare m record; hit boolean; direct boolean;
begin
 select direct_key is not null into direct from public.workspace_chats where id=new.chat_id;
 for m in select cm.* from public.workspace_chat_members cm
  left join panda_messenger.presence p on p.uid=cm.user_id
  where cm.chat_id=new.chat_id and cm.user_id<>new.sender_id and not cm.muted
  and coalesce(cm.silence_until,now())<=now() and coalesce(p.state,'')<>'busy' loop
  hit:=panda_messenger.mentioned(new.id,m.user_id,new.chat_id,new.body);
  if not hit and (m.mentions_only or not exists(select from public.notification_devices d where d.user_id=m.user_id)) then continue; end if;
  insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key,actor)
   values(m.user_id,case when hit then 'mention' when direct then 'direct' else 'group' end,'messenger',
    case when hit then 'Вас упомянули в чате' else 'Новое сообщение' end,'Открыть сообщение',
    '/messenger?chat='||new.chat_id||'&message='||new.id,'message:'||new.id,new.sender_id)
   on conflict(recipient_id,dedupe_key) do nothing;
 end loop;
 return null;
end $$;
create constraint trigger panda_message_notice after insert on public.workspace_chat_messages
 deferrable initially deferred for each row execute function panda_messenger.deliver_notice();

create function panda_messenger.membership_notice() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.user_id is distinct from auth.uid() and exists(select from public.workspace_chats where id=new.chat_id and direct_key is null)
 and (tg_op='INSERT' or new.moderator is distinct from old.moderator) then
  insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key,actor)
   values(new.user_id,'membership','messenger',
    case when tg_op='INSERT' then 'Вас добавили в группу' when new.moderator then 'Вы назначены модератором' else 'Права модератора сняты' end,
    'Открыть группу','/messenger?chat='||new.chat_id,'membership:'||new.chat_id||':'||clock_timestamp(),auth.uid());
 end if;
 return null;
end $$;
create trigger panda_membership_notice after insert or update of moderator on public.workspace_chat_members
 for each row execute function panda_messenger.membership_notice();

-- Enforce current task and group membership also for old records and queued pushes.
create function public.panda_notice_visible(n public.app_notifications) returns boolean language plpgsql stable security definer set search_path='' as $$
declare cid uuid; tid uuid; mid bigint;
begin
 if n.category='tasks' then
  tid:=coalesce(n.task_ref,substring(n.href from '[?&]task=([a-f0-9-]{36})')::uuid);
  if tid is not null then return exists(select from public.workspace_tasks t where t.id=tid and
   panda_tasks.allowed(t,n.recipient_id,case when n.href like '/admin/%' then 'admin' else 'work' end)); end if;
 end if;
 if n.category='messenger' then
  cid:=substring(n.href from '[?&]chat=([a-f0-9-]{36})')::uuid;
  if cid is not null and not exists(select from public.workspace_chat_members where chat_id=cid and user_id=n.recipient_id) then return false; end if;
  tid:=substring(n.href from '[?&]topic=([a-f0-9-]{36})')::uuid;
  if tid is not null and not exists(select from panda_messenger.topic_members where topic=tid and uid=n.recipient_id) then return false; end if;
  if n.kind in ('direct','group','mention') then
   mid:=substring(n.href from '[?&]message=([0-9]+)')::bigint;
   return exists(select from public.workspace_chat_messages m join public.workspace_chat_members cm on cm.chat_id=m.chat_id
    where m.id=mid and m.removed_at is null and not exists(select from panda_messenger.hidden_messages h where h.uid=n.recipient_id and h.mid=m.id) and cm.user_id=n.recipient_id and m.id>cm.joined_after
     and (n.kind='mention' or (cm.last_read<m.id and not cm.muted and not cm.mentions_only and coalesce(cm.silence_until,now())<=now())));
  end if;
 end if;
 return true;
end $$;
revoke all on function public.panda_notice_visible(public.app_notifications) from public,anon,authenticated;
grant execute on function public.panda_notice_visible(public.app_notifications) to service_role;
create view public.personal_notice_feed with (security_invoker=true) as
 select n.*,trim(concat_ws(' ',p.first_name,p.last_name)) person,p.avatar_path
 from public.app_notifications n left join public.app_profiles p on p.id=n.actor
 where public.panda_notice_visible(n);
revoke all on public.personal_notice_feed from public,anon,authenticated;
grant select on public.personal_notice_feed to service_role;
notify pgrst,'reload schema';
commit;
