begin;

-- Keep the original reaction codes and counts when displaying their PANDA equivalents.
alter table public.workspace_chat_reactions drop constraint workspace_chat_reactions_emoji_check,
  add constraint workspace_chat_reactions_emoji_check check (emoji in (
    '😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','🫠','👌',
    '😊','😇','❤️','😍','🔥','😘','😗','☺️','😚','😙','🥲','😋',
    '😛','😜','🤪','😝','🤑','🤗','🤭','🫢','🫣','🤫','🤔','👍',
    '🤐','🤨','😐','😑','😶','🫥','😶‍🌫️','😏','😒','🙄','😬','😮‍💨',
    '🤥','🫨','🙂‍↔️','🙂‍↕️','😌','😔','😪','🤤','😴','🫩','😷','🤒',
    '🤕','🤢','🤮','🤧','🥵','🥶','🥴','😵','😵‍💫','🤯','🤠','👏',
    '🥸','😎','🤓','🧐','😕','🫤','😟','🙁','☹️','😮','😯','😲',
    '😳','🫪','🥺','🥹','😦','😧','😨','😰','😥','😢','😭','😱',
    '😖','😣','😞','😓','😩','😫','🥱','😤','😡','😠','🤬','😈',
    '👿','🤡','👹','👀'
  ));

alter table public.workspace_chat_members add column removed_locally boolean not null default false;

create or replace function public.workspace_chat_create_everyday(
  p_members uuid[], p_title text, p_request uuid, p_avatar text default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := public.workspace_chat_actor();
  chat uuid;
  photo boolean := coalesce(p_avatar like 'groups/%',false);
begin
  if p_avatar is not null and nullif(btrim(p_title), '') is null then
    raise exception 'Аватар доступен для группового чата';
  end if;
  if photo and (p_avatar is distinct from 'groups/'||actor||'/'||p_request||'.jpg'
      or not exists (select from storage.objects where bucket_id='workspace-group-photos' and name=p_avatar)) then
    raise exception 'Фото группы недоступно' using errcode='42501';
  end if;
  chat := public.workspace_chat_create(p_members, p_title, p_request);
  if p_avatar is not null then
    update public.workspace_chats
      set group_photo=case when photo then p_avatar end, group_avatar=case when not photo then p_avatar end
      where id=chat and owner_id=actor and direct_key is null and group_avatar is null and group_photo is null;
    if photo and not exists (select from public.workspace_chats where id=chat and group_photo=p_avatar and owner_id=actor)
      then raise exception 'Не удалось сохранить фото'; end if;
  end if;
  if nullif(btrim(p_title),'') is null then
    update public.workspace_chat_members set removed_locally=false, archived=false where chat_id=chat and user_id=actor;
  end if;
  return chat;
end $$;

-- All roster changes lock the chat first, including transfer-and-leave.
create function public.workspace_group_action(p_op text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := public.workspace_chat_actor();
  cid uuid := (p_args->>'chat')::uuid;
  target uuid := (p_args->>'user')::uuid;
  photo text := p_args->>'photo';
  ch public.workspace_chats;
  me public.workspace_chat_members;
  previous uuid[];
  new_members uuid[];
  latest bigint;
  owns boolean;
begin
  select * into ch from public.workspace_chats where id=cid for update;
  select * into me from public.workspace_chat_members where user_id=actor and chat_id=cid;
  if not found then raise exception 'Чат недоступен' using errcode='42501'; end if;
  if p_op='clear' or (p_op='hide' and ch.direct_key is not null) then
    insert into panda_messenger.hidden_messages(uid,mid)
      select actor,id from public.workspace_chat_messages where chat_id=cid on conflict do nothing;
    delete from panda_messenger.flags f using public.workspace_chat_messages x
      where x.chat_id=cid and x.id=f.mid and f.uid=actor;
    update public.workspace_chat_members set removed_locally=p_op='hide',flag_unread=false,
      pinned_at=case when p_op='hide' then null else pinned_at end
      where chat_id=cid and user_id=actor;
    perform public.workspace_chat_signal(array[actor]);
    return '{}'::jsonb;
  end if;
  if ch.direct_key is not null then raise exception 'Только для группы'; end if;
  owns := ch.owner_id is not distinct from actor;
  select array_agg(user_id) into previous from public.workspace_chat_members where chat_id=cid;
  if p_op='delete' and owns then
    delete from public.workspace_chats where id=cid;
  elsif p_op in ('transfer','leave') and (owns or p_op='leave') then
    if owns then
      if target is null or target=actor or target<>all(previous) or not exists (
        select from public.app_user_access where user_id=target and not is_blocked and system_role is not null
      ) then raise exception 'Выберите нового владельца'; end if;
      update public.workspace_chats set owner_id=target where id=cid;
      update public.workspace_chat_members set moderator=false where chat_id=cid and user_id in (actor,target);
    end if;
    if p_op='leave' then
      delete from public.workspace_chat_members where chat_id=cid and user_id=actor;
    end if;
  elsif p_op='edit' and (owns or me.moderator) then
    if photo is not null and (not public.workspace_group_photo_access(photo,true)
      or not exists(select from storage.objects where bucket_id='workspace-group-photos' and name=photo))
      then raise exception 'Фото недоступно'; end if;
    update public.workspace_chats set title=btrim(p_args->>'title'),description=btrim(coalesce(p_args->>'description','')),
      group_photo=coalesce(photo,group_photo),group_avatar=case when photo is null then group_avatar end where id=cid;
  elsif p_op='add' and (owns or me.moderator) then
    new_members:=array(select distinct x::uuid from jsonb_array_elements_text(p_args->'members') x where x::uuid<>all(previous));
    if cardinality(new_members)=0 or cardinality(new_members)+cardinality(previous)>50 or exists (
      select from unnest(new_members) u where not exists(
        select from public.app_user_access a join public.app_profiles p on p.id=a.user_id
        where a.user_id=u and not a.is_blocked and a.system_role is not null)
    ) then raise exception 'Проверьте состав группы. Лимит 50 человек'; end if;
    select coalesce(max(id),0) into latest from public.workspace_chat_messages where chat_id=cid;
    insert into public.workspace_chat_members(chat_id,user_id,last_read,joined_after)
      select cid,u,latest,latest from unnest(new_members) u;
  elsif p_op='remove' and (owns or me.moderator) and target<>actor and target is distinct from ch.owner_id then
    delete from public.workspace_chat_members where chat_id=cid and user_id=target and (owns or not moderator);
    if not found then raise exception 'Нельзя исключить участника'; end if;
  elsif p_op='role' and owns and target<>actor then
    update public.workspace_chat_members set moderator=(p_args->>'enabled')::boolean where chat_id=cid and user_id=target;
  else raise exception 'Действие недоступно' using errcode='42501';
  end if;
  perform public.workspace_chat_signal(previous||new_members);
  return '{}'::jsonb;
end $$;
revoke all on function public.workspace_group_action(text,jsonb) from public,anon;
grant execute on function public.workspace_group_action(text,jsonb) to authenticated;

-- Private replies never enter public message history, notifications, previews or search.
create table panda_messenger.topics (
  id uuid primary key default gen_random_uuid(),
  chat uuid not null references public.workspace_chats on delete cascade,
  source bigint not null references public.workspace_chat_messages on delete cascade,
  creator uuid not null,
  title text not null check(length(btrim(title)) between 1 and 120),
  object_path text check(length(object_path)<=500),
  object_name text check(length(object_name)<=120),
  result text check(length(btrim(result)) between 1 and 3000),
  published boolean not null default false,
  updated timestamptz not null default now(),
  unique(id,chat)
);
create index topics_source on panda_messenger.topics(source);
create index topics_object on panda_messenger.topics(object_path) where object_path is not null;
create table panda_messenger.topic_members (
  topic uuid, chat uuid not null, uid uuid, seen bigint not null default 0,
  invitation boolean not null default true,
  primary key(topic,uid),
  foreign key(topic,chat) references panda_messenger.topics(id,chat) on delete cascade,
  foreign key(chat,uid) references public.workspace_chat_members(chat_id,user_id) on delete cascade
);
create index topic_members_user on panda_messenger.topic_members(uid,chat);
create table panda_messenger.topic_posts (
  id bigint generated always as identity primary key,
  topic uuid not null references panda_messenger.topics on delete cascade,
  author uuid not null,
  body text not null check(length(btrim(body)) between 1 and 4000),
  options text[],
  created timestamptz not null default now()
);
create index topic_posts_page on panda_messenger.topic_posts(topic,id);
create table panda_messenger.topic_votes (
  post bigint references panda_messenger.topic_posts on delete cascade,
  uid uuid, choice int not null,
  primary key(post,uid)
);
alter table panda_messenger.topics enable row level security;
alter table panda_messenger.topic_members enable row level security;
alter table panda_messenger.topic_posts enable row level security;
alter table panda_messenger.topic_votes enable row level security;
revoke all on panda_messenger.topics,panda_messenger.topic_members,panda_messenger.topic_posts,
  panda_messenger.topic_votes from public,anon,authenticated;

create or replace function public.workspace_chats_list()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object('user_id', actor, 'chats', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', coalesce(c.title, members.peer_name, 'Сотрудник'),
      'is_group', c.direct_key is null, 'member_count', members.total,
      'avatar_path', case when c.direct_key is not null then members.peer_avatar else c.group_photo end,
      'preview', left(coalesce(nullif(latest.body, ''), latest.file_name), 150),
      'preview_sticker', latest.sticker,
      'preview_sender', case when c.direct_key is null and latest.id is not null then
        coalesce(nullif(btrim(concat_ws(' ', sender.first_name, sender.last_name)), ''), 'Сотрудник')
      end,
      'topic_unread', exists(select from panda_messenger.topic_members tm where tm.chat=c.id and tm.uid=actor
        and (tm.invitation or exists(select from panda_messenger.topic_posts tp
          where tp.topic=tm.topic and tp.id>tm.seen and tp.author<>actor))),
      'last_at', latest.created_at, 'unread', unread.total, 'muted', my.muted
    ) order by coalesce(latest.created_at, c.created_at) desc, c.id)
    from public.workspace_chat_members my
    join public.workspace_chats c on c.id = my.chat_id
    cross join lateral (
      select count(*) as total,
        max(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '')) filter (where m.user_id <> actor) as peer_name,
        max(p.avatar_path) filter (where m.user_id <> actor) as peer_avatar
      from public.workspace_chat_members m join public.app_profiles p on p.id = m.user_id
      where m.chat_id = c.id
    ) members
    left join lateral (
      select id, body, file_name, created_at, sticker, sender_id from panda_messenger.visible_messages
      where chat_id = c.id order by id desc limit 1
    ) latest on true
    left join public.app_profiles sender on sender.id = latest.sender_id and c.direct_key is null
    cross join lateral (
      select count(*) as total from panda_messenger.visible_messages
      where chat_id = c.id and id > my.last_read and sender_id is distinct from actor
    ) unread
    where my.user_id = actor and (not my.removed_locally or latest.id is not null)
  ), '[]'::jsonb));
end;
$$;

create function panda_messenger.topic_departure() returns trigger language plpgsql security definer set search_path='' as $$
declare successor uuid;
begin
  delete from public.app_notifications where recipient_id=old.uid and href='/messenger?chat='||old.chat||'&topic='||old.topic;
  if exists(select from panda_messenger.topics where id=old.topic and creator=old.uid) then
    select m.uid into successor from panda_messenger.topic_members m
      join public.app_user_access a on a.user_id=m.uid
      where m.topic=old.topic order by a.is_blocked, m.uid limit 1;
    if successor is null then delete from panda_messenger.topics where id=old.topic;
    else update panda_messenger.topics set creator=successor where id=old.topic; end if;
  end if;
  return old;
end $$;
revoke all on function panda_messenger.topic_departure() from public,anon,authenticated;
create trigger topic_departure after delete on panda_messenger.topic_members
  for each row execute function panda_messenger.topic_departure();

create function public.workspace_discussions(p_op text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.workspace_chat_actor();
  cid uuid:=(p_args->>'chat')::uuid;
  tid uuid:=(p_args->>'topic')::uuid;
  src bigint:=(p_args->>'source')::bigint;
  val text:=btrim(p_args->>'value');
  obj text:=nullif(p_args->>'path','');
  t panda_messenger.topics;
  others uuid[];
  new_members uuid[];
  before_ids uuid[];
  opts text[];
  pid bigint:=(p_args->>'post')::bigint;
  sel int:=(p_args->>'choice')::int;
  token uuid:=gen_random_uuid();
  payload jsonb;
  newest bigint;
  link text;
begin
  if p_op in ('list','linked') then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id',d.id,'chat',d.chat,'title',d.title,'creator',d.creator,'source',d.source,
      'result',d.result,'published',d.published,'path',d.object_path,'object',d.object_name,
      'members',array(select uid from panda_messenger.topic_members where topic=d.id order by uid=d.creator desc,uid),
      'count',r.n,'unread',greatest(r.fresh,m.invitation::int),'updated',d.updated
    ) order by d.updated desc) from panda_messenger.topic_members m
    join panda_messenger.topics d on d.id=m.topic
    cross join lateral (select count(*) n,count(*) filter(where id>m.seen and author<>actor) fresh
      from panda_messenger.topic_posts where topic=d.id) r
    where m.uid=actor and ((p_op='list' and d.chat=cid) or (p_op='linked' and d.object_path=obj))), '[]');
  end if;
  -- Same lock order as group actions, including explicit publication to the group.
  if p_op in ('create','members','publish') then
    perform 1 from public.workspace_chats where id=cid for update;
  end if;
  if not exists(select from public.workspace_chat_members m join public.workspace_chats c on c.id=m.chat_id
      where m.user_id=actor and m.chat_id=cid and c.direct_key is null)
    then raise exception 'Группа недоступна' using errcode='42501'; end if;
  if p_op='create' then
    if not exists(select from panda_messenger.visible_messages where chat_id=cid and id=src and removed_at is null)
      then raise exception 'Сообщение недоступно'; end if;
    if obj is not null and (obj !~ '^/(sku-list|orders|ved-orders|ved|tasks|registry|commercial-offers|zakup)([/?]|$)'
       or obj ~ '[[:cntrl:]]' or strpos(obj,chr(92))>0 or obj like '%..%' or length(btrim(coalesce(p_args->>'object','')))=0)
      then raise exception 'Проверьте ссылку на объект'; end if;
    insert into panda_messenger.topics(chat,source,creator,title,object_path,object_name)
      values(cid,src,actor,btrim(p_args->>'title'),obj,case when obj is not null then p_args->>'object' end)
      returning id into tid;
    insert into panda_messenger.topic_members(topic,chat,uid,invitation) values(tid,cid,actor,false);
  else
    select d.* into t from panda_messenger.topics d join panda_messenger.topic_members m on m.topic=d.id
      where d.id=tid and d.chat=cid and m.uid=actor for update of d;
    if not found then raise exception 'Обсуждение недоступно' using errcode='42501'; end if;
    if p_op in ('members','resolve','reopen','publish') and t.creator<>actor
      then raise exception 'Доступно только создателю обсуждения' using errcode='42501'; end if;
  end if;
  link:='/messenger?chat='||cid||'&topic='||tid;
  before_ids:=array(select uid from panda_messenger.topic_members where topic=tid);
  if p_op in ('create','members') then
    others:=array(select distinct x::uuid from jsonb_array_elements_text(p_args->'members') x where x::uuid<>actor);
    if (p_op='create' and cardinality(others)=0) or exists(select from unnest(others) u where not exists(
      select from public.workspace_chat_members m join public.app_user_access a on m.user_id=a.user_id
      where m.chat_id=cid and m.user_id=u and not a.is_blocked and a.system_role is not null))
      then raise exception 'Выберите участников из этой группы'; end if;
    new_members:=array(select u from unnest(others) u where u<>all(before_ids));
    delete from panda_messenger.topic_members where topic=tid and uid<>actor and uid<>all(others);
    insert into panda_messenger.topic_members(topic,chat,uid) select tid,cid,u from unnest(new_members) u;
  elsif p_op='view' then
    select max(id) into newest from panda_messenger.topic_posts where topic=tid;
    if coalesce((p_args->>'read')::boolean,false) then
      update panda_messenger.topic_members set seen=greatest(seen,coalesce(newest,0)),invitation=false
        where topic=tid and uid=actor and (invitation or seen<newest);
    end if;
    select jsonb_build_object(
      'quote',(select jsonb_build_object('author',q.sender_id,'created',q.created_at,
        'body',left(coalesce(nullif(q.body,''),q.file_name,'Стикер'),240))
        from panda_messenger.visible_messages q where q.id=t.source and q.removed_at is null),
      'posts',coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'body',p.body,'author',p.author,'created',p.created,'options',p.options,
        'choice',(select choice from panda_messenger.topic_votes where post=p.id and uid=actor),
        'votes',(select jsonb_object_agg(v.choice,v.n) from (select choice,count(*) n
          from panda_messenger.topic_votes where post=p.id group by choice) v)
      ) order by p.id) from (select * from panda_messenger.topic_posts where topic=tid
        and (pid is null or id<pid) order by id desc limit 100) p),'[]')
    ) into payload;
    return payload;
  elsif p_op='resolve' and t.result is null and length(val) between 1 and 3000 then
    update panda_messenger.topics set result=val where id=tid;
  elsif p_op='reopen' and t.result is not null then
    update panda_messenger.topics set result=null,published=false where id=tid;
  elsif p_op='publish' and t.result is not null and not t.published and length(val) between 1 and 3000 then
    perform panda_messenger.run('send',jsonb_build_object('chat',cid,'request',token,'value','Итог обсуждения'||chr(10)||val));
    update panda_messenger.topics set published=true where id=tid;
  elsif p_op in ('reply','poll') and t.result is null then
    if p_op='poll' then
      opts:=array(select btrim(x) from jsonb_array_elements_text(p_args->'options') x);
      if cardinality(opts) not between 2 and 10 or exists(select from unnest(opts) x
         where x is null or length(x) not between 1 and 120) or cardinality(opts)<>(select count(distinct lower(x)) from unnest(opts) x)
        then raise exception 'Укажите от 2 до 10 разных вариантов'; end if;
    end if;
    insert into panda_messenger.topic_posts(topic,author,body,options) values(tid,actor,val,opts);
  elsif p_op='vote' and t.result is null and exists(select from panda_messenger.topic_posts
       where topic=tid and id=pid and sel between 1 and cardinality(options)) then
    insert into panda_messenger.topic_votes(post,uid,choice) values(pid,actor,sel)
      on conflict(post,uid) do update set choice=excluded.choice;
  else raise exception 'Действие недоступно'; end if;

  update panda_messenger.topics set updated=clock_timestamp() where id=tid;
  if p_op in ('create','members','reply','poll','resolve','reopen') then
    insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key)
      select m.uid,'chat_thread','messenger',
        case when p_op in ('create','members') then 'Вас пригласили в обсуждение'
             when p_op='resolve' then 'Подведён итог обсуждения'
             when p_op='reopen' then 'Обсуждение возобновлено' else 'Новый ответ в обсуждении' end,
        'Открыть обсуждение',link,'topic:'||token
      from panda_messenger.topic_members m join public.workspace_chat_members g on g.user_id=m.uid and g.chat_id=m.chat
      where m.topic=tid and m.uid<>actor and not g.muted and coalesce(g.silence_until,now())<=now()
        and (case when p_op in ('create','members') then m.uid=any(new_members) else not g.mentions_only end)
      on conflict(recipient_id,dedupe_key) do nothing;
  end if;
  perform public.workspace_chat_signal(before_ids||new_members);
  return jsonb_build_object('id',tid);
end $$;
revoke all on function public.workspace_discussions(text,jsonb) from public,anon;
grant execute on function public.workspace_discussions(text,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
