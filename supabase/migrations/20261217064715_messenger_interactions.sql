begin;

-- A personal return point is independent of read receipts, which must never move backwards.
alter table public.workspace_chat_members add column resume_message bigint;
create function panda_messenger.clear_return_point() returns trigger
language plpgsql set search_path='' as $$
begin
  if not new.flag_unread then new.resume_message:=null;end if;
  return new;
end $$;
revoke all on function panda_messenger.clear_return_point() from public,anon,authenticated;
create trigger panda_reset_return_point before update of last_read,flag_unread on public.workspace_chat_members
  for each row execute function panda_messenger.clear_return_point();

alter table public.workspace_chat_reactions drop constraint workspace_chat_reactions_emoji_check,
  add constraint workspace_chat_reactions_emoji_check check (emoji in
  ('👍','❤️','🔥','👏','😂','👀','😭','😍','👌'));

create function panda_messenger.interact(op text, args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := public.workspace_chat_actor();
  cid uuid := (args->>'chat')::uuid;
  mid bigint := (args->>'id')::bigint;
  result jsonb;
  msg public.workspace_chat_messages%rowtype;
  peer uuid;
  reason text := left(btrim(coalesce(args->>'value','')),400);
begin
  if op='index' then
    result:=panda_messenger.run('index',args);
    return result || jsonb_build_object('chats',coalesce((
      select jsonb_agg(item || jsonb_build_object('resume',case when cm.flag_unread then cm.resume_message end) order by n)
        from jsonb_array_elements(result->'chats') with ordinality c(item,n)
        join public.workspace_chat_members cm on cm.chat_id=(item->>'id')::uuid and cm.user_id=actor
    ),'[]'::jsonb));
  end if;
  if not exists(select from public.workspace_chat_members where user_id=actor and chat_id=cid) then
    raise exception 'Чат недоступен' using errcode='42501';
  end if;
  if op='common' then
    select cm.user_id into peer from public.workspace_chat_members cm
      join public.workspace_chats c on c.id=cm.chat_id
      where cm.chat_id=cid and cm.user_id<>actor and c.direct_key is not null;
    return coalesce((select jsonb_agg(mine.chat_id order by mine.chat_id)
      from public.workspace_chat_members mine
      join public.workspace_chat_members theirs on theirs.chat_id=mine.chat_id and theirs.user_id=peer
      join public.workspace_chats c on c.id=mine.chat_id and c.direct_key is null
      where mine.user_id=actor),'[]'::jsonb);
  elsif op='people' then
    result:=panda_messenger.run(op,args);
    return coalesce((select jsonb_agg(item||jsonb_build_object('avatar',p.avatar_path) order by n)
      from jsonb_array_elements(result) with ordinality t(item,n)
      join public.app_profiles p on p.id=(item->>'id')::uuid),'[]'::jsonb);
  elsif op='resume' then
    update public.workspace_chat_members set resume_message=null,flag_unread=false
      where user_id=actor and chat_id=cid and resume_message is not distinct from mid and flag_unread;
    if found then perform public.workspace_chat_signal(array[actor]); end if;
    return '{}';
  end if;
  select * into msg from public.workspace_chat_messages where id=mid and chat_id=cid and removed_at is null;
  if not found then raise exception 'Сообщение недоступно' using errcode='42501';end if;
  if op='unread_from' then
    update public.workspace_chat_members set resume_message=mid,flag_unread=true
      where user_id=actor and chat_id=cid;
    perform public.workspace_chat_signal(array[actor]);
  elsif op='report' and msg.sender_id is distinct from actor and length(reason)>0 then
    -- Never copy a private conversation or grant its contents to a non-member.
    if not exists(select from public.app_user_access a where not a.is_blocked
          and a.admin_level in ('admin','senior_admin') and a.user_id<>msg.sender_id) then
      raise exception 'Нет доступных администраторов';
    end if;
    insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key)
      select a.user_id,'chat_report','messenger','Жалоба на сообщение №'||mid,
        'От '||concat_ws(' ',p.first_name,p.last_name)||' · '||reason,
        case when exists(select from public.workspace_chat_members cm where cm.user_id=a.user_id and cm.chat_id=cid)
          then '/messenger?chat='||cid||'&message='||mid else '/messenger' end,
        'report:'||actor||':'||mid
      from public.app_user_access a join public.app_profiles p on p.id=actor
      where a.admin_level in ('admin','senior_admin') and not a.is_blocked and a.user_id<>msg.sender_id
      on conflict(recipient_id,dedupe_key) do nothing;
  else raise exception 'Действие недоступно' using errcode='42501';
  end if;
  return '{}';
end $$;
revoke all on function panda_messenger.interact(text,jsonb) from public,anon;
grant execute on function panda_messenger.interact(text,jsonb) to authenticated;

create or replace function public.workspace_messenger_hub(p_op text,p_args jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
  select case when p_op in ('index','common','people','unread_from','resume','report')
    then panda_messenger.interact(p_op,p_args) else panda_messenger.run(p_op,p_args) end
$$;
notify pgrst,'reload schema';
commit;
