begin;

-- Keep the six existing IDs so previously sent stickers use the new artwork.
alter table public.workspace_chat_messages
  drop constraint workspace_chat_messages_sticker_check,
  add constraint workspace_chat_messages_sticker_check check (sticker in (
    'hello', 'thanks', 'ok', 'looking', 'done', 'fire', 'v-rabote',
    'minutku', 'est-vopros', 'otpravil', 'ne-shoditsya', 'popravlyu', 'hahaha', 'poceluy',
    'ustal', 'zloy', 'umilenie', 'ne-soglasovano', 'oy', 'fuh', 'obnimayu',
    'ura'
  ));

create or replace function public.workspace_chat_send_message(
  p_chat uuid, p_request uuid, p_body text, p_file_name text default null, p_sticker text default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  message_id bigint;
  sticker_body text := case p_sticker
    when 'hello' then 'Привет!'
    when 'thanks' then 'Спасибо!'
    when 'ok' then 'Договорились'
    when 'looking' then 'Смотрю'
    when 'done' then 'Готово'
    when 'fire' then 'Огонь!'
    when 'v-rabote' then 'В работе'
    when 'minutku' then 'Минутку'
    when 'est-vopros' then 'Есть вопрос'
    when 'otpravil' then 'Отправил'
    when 'ne-shoditsya' then 'Не сходится'
    when 'popravlyu' then 'Поправлю'
    when 'hahaha' then 'Хахахаха'
    when 'poceluy' then 'Поцелуй'
    when 'ustal' then 'Устал'
    when 'zloy' then 'Злой'
    when 'umilenie' then 'Умиление'
    when 'ne-soglasovano' then 'Не согласовано'
    when 'oy' then 'Ой'
    when 'fuh' then 'Фух'
    when 'obnimayu' then 'Обнимаю'
    when 'ura' then 'Ура!'
  end;
begin
  if p_sticker is not null and (sticker_body is null or p_file_name is not null or btrim(coalesce(p_body, '')) <> '') then
    raise exception 'Недоступный стикер';
  end if;
  message_id := public.workspace_chat_send(p_chat, p_request, coalesce(sticker_body, p_body), p_file_name);
  if p_sticker is not null then
    update public.workspace_chat_messages set sticker = p_sticker
    where id = message_id and sender_id = actor and sticker is null and body = sticker_body and file_path is null;
  end if;
  return (
    select to_jsonb(m) || jsonb_build_object('sender_name', btrim(concat_ws(' ', p.first_name, p.last_name)))
    from public.workspace_chat_messages m join public.app_profiles p on p.id = m.sender_id
    where m.id = message_id and m.sender_id = actor
  );
end;
$$;

commit;
