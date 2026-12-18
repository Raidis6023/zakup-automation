"use client";
import { useState, useEffect } from "react";
import { Avatar } from "./appearance";
import { ChatIcon } from "./ChatIcon";
import {
  hub, notificationLabel,
  SearchPanel,
  Modal,
  MediaThumb,
  status,
  usePeople,
  type Client,
  type Hit,
  type ChatInfo,

} from "./Hub";
import s from "./messenger.module.css";

import { below, EditGroup, Roster, Sound } from "./GroupSettings";
import type { Point } from "./chatInteractions";
import { TopicList } from "./Discussions";

const categories = {
  roster: "Участники",
  topics: "Обсуждения",
  common: "Общие чаты",
  media: "Медиа",
  files: "Файлы",
  voice: "Голосовые",
  links: "Ссылки",
  pins: "Закреплённые",
  saved: "Избранное",
};
type Tab = keyof typeof categories;
const month = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
const day = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
function Library({
  client,
  chat,
  kind,
  chats,
  open,
}: {
  client: Client;
  chat: string;
  kind: Tab;
  chats: ChatInfo[];
  open: (chat: string, id?: number) => void;
}) {
  const [common, groups] = useState<string[]>([]),
    [items, setItems] = useState<Hit[]>([]);
  const [busy, loading] = useState(true),
    [failed, fail] = useState(false),
    [more, setMore] = useState(false);
  const [cursor, setCursor] = useState<number>(),
    [attempt, retry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      if (kind === "common") {
        const ids = await hub<string[]>(client, "common", { chat }, abort.signal);
        if (!abort.signal.aborted) groups(ids);
      } else {
        const list = await hub<Hit[]>(client, "search", { chat, kind, id: cursor }, abort.signal);
        if (abort.signal.aborted) return;
        setItems((prev) => (cursor ? [...prev, ...list] : list));
        setMore(list.length === 60);
      }
    }
    void load()
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      })
      .finally(() => {
        if (!abort.signal.aborted) loading(false);
      });
    return () => abort.abort();
  }, [client, chat, kind, cursor, attempt]);
  const shared = chats.filter((c) => common.includes(c.id));
  const sections = new Map<string, Hit[]>();
  for (const item of items) {
    const key = month.format(new Date(item.created_at));
    if (!sections.has(key)) sections.set(key, []);
    sections.get(key)!.push(item);
  }
  return (
    <div className={s.library} role="tabpanel" aria-label={categories[kind]}>
      {shared.map((c) => (
        <button key={c.id} className={s.libraryRow} onClick={() => open(c.id)}>
          <Avatar client={client} path={c.avatar_path} name={c.title} symbol={c.group_avatar} />
          <strong>{c.title}</strong>
        </button>
      ))}
      {Array.from(sections, ([label, entries]) => (
        <section key={label}>
          <h3>{label}</h3>
          <div className={kind === "media" ? s.mediaGrid : s.fileList}>
            {entries.map((item) => (
              <button
                key={item.id}
                className={kind === "media" ? s.tile : s.libraryRow}
                aria-label={"Перейти к сообщению · " + (item.file_name || item.body.slice(0, 75) || "Стикер")}
                title={item.file_name || item.body || "Стикер"}
                onClick={() => open(item.chat_id, item.id)}
              >
                {kind === "media" ? (
                  <MediaThumb client={client} item={item} />
                ) : (
                  <>
                    <ChatIcon
                      name={
                        kind === "links"
                          ? "link"
                          : kind === "pins"
                            ? "pin"
                            : kind === "saved"
                              ? "saved"
                              : "download"
                      }
                    />
                    <span>
                      <strong>
                        {(kind === "links" ? item.body : item.file_name || item.body) || "Стикер"}
                      </strong>
                      <small>
                        {item.sender_name} · {day.format(new Date(item.created_at))}
                      </small>
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        </section>
      ))}
      {busy ? (
        <p role="status">Загрузка…</p>
      ) : failed ? (
        <button
          onClick={() => {
            loading(true);
            fail(false);
            retry((n) => n + 1);
          }}
        >
          Повторить загрузку
        </button>
      ) : !items.length && !shared.length ? (
        <p>Здесь пока ничего нет</p>
      ) : (
        more && (
          <button
            onClick={() => {
              loading(true);
              setCursor(items.at(-1)!.id);
            }}
          >
            Показать ещё
          </button>
        )
      )}
    </div>
  );
}
export function ChatProfile({
  chat,
  client,
  chats,
  user,
  close,
  open,
  options,
  files,
}: {
  chat: ChatInfo;
  client: Client;
  chats: ChatInfo[];
  user: string;
  close: () => void;
  open: (chat: string, id?: number, topic?:string) => void;
  options: (point: Point) => void;
  files?: () => void;
}) {
  const people=usePeople(client,chat.id);
  const [kind, show] = useState<Tab>(chat.is_group?"roster":"media");
  const [sound,S]=useState<Point>();
  const [edit,E]=useState(false);
  const [now,clock] = useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>clock(Date.now()),30000);return ()=>clearInterval(timer)},[]);
  const tabs=(Object.keys(categories) as Tab[]).filter(k=>chat.is_group?k!=="common":k!=="roster"&&k!=="topics");
  const primary=tabs.filter(k=>!["voice","pins","saved","links"].includes(k));
  const extra=tabs.filter(k=>!primary.includes(k));
  const muted = chat.muted || !!(chat.silence_until && Date.parse(chat.silence_until) > now);
  const [search,F]=useState<Point>();
  return (
    <Modal wide title={chat.is_group ? "Сведения о группе" : "Профиль собеседника"} close={close}>
      <div className={s.profile}>
        <Avatar name={chat.title} client={client} path={chat.avatar_path} symbol={chat.group_avatar} />
        <h2>{chat.title}</h2>
        <small>
          {chat.is_group
            ? chat.member_count+" участников · "+people.filter(p=>p.online).length+" в сети"
            : status(people.find(p=>p.id!==user) ?? { ...chat, online: !!chat.online })}
        </small>
        <div className={s.profileActions}>
          <button onClick={() => open(chat.id)}>
            <ChatIcon name="chat" />
            Чат
          </button>
          <button
            onClick={e=>S(below(e.currentTarget))}
            aria-pressed={!muted}
            title={notificationLabel(chat,now)}
          >
            <ChatIcon name={muted ? "mute" : "bell"} />
            {muted ? "Без звука" : chat.mentions_only?"Только @":"Звук"}
          </button>
          <button onClick={e=>F(below(e.currentTarget))}><ChatIcon name="search"/>Найти</button>
          {chat.is_group&&(chat.owner||chat.moderator) && (
            <button onClick={()=>E(true)}>
              <ChatIcon name="notes" />
              Изменить
            </button>
          )}
          <button onClick={e=>options(below(e.currentTarget))} aria-haspopup="dialog" title="Ещё">
            <ChatIcon name="more" />
            Ещё
          </button>
        </div>
        {sound&&<Sound client={client} chat={chat} point={sound} close={()=>S(undefined)}/>}
        {edit&&<EditGroup client={client} chat={chat} user={user} close={()=>E(false)}/>}
        {search&&<SearchPanel client={client} chat={chat.id} chats={chats} people={people} close={()=>F(undefined)} open={open}/>}
      </div>
      <div className={s.attachments}>
        <div className={s.libraryTabs}>
          <div role="tablist" aria-label="Вложения" className={s.tabs} onKeyDown={e=>{
            const keys=["Home","End","ArrowLeft","ArrowRight"];
            if(!keys.includes(e.key))return;
            e.preventDefault();
            const current=primary.indexOf(kind);
            const index=e.key==="Home"?0:e.key==="End"?primary.length-1:
              (current+(e.key==="ArrowLeft"?-1:1)+primary.length)%primary.length;
            show(primary[index]);
            e.currentTarget.querySelectorAll("button")[index]?.focus();
          }}>
            {primary.map((k,i)=><button role="tab" key={k} aria-selected={kind===k}
              tabIndex={kind===k||(!primary.includes(kind)&&!i)?0:-1}
              onClick={()=>show(k)}>{categories[k]}</button>)}
          </div>
          <select aria-label="Дополнительные разделы профиля" value={extra.includes(kind)?kind:""} onChange={e=>show(e.target.value as Tab)}>
            <option disabled value="">Другие</option>
            {extra.map(k=><option key={k} value={k}>{categories[k]}</option>)}
          </select>
        </div>
        {kind==="roster"?<Roster client={client} chat={chat} people={people} user={user}/>:
         kind==="topics"?<TopicList client={client} chat={chat.id} open={id=>open(chat.id,undefined,id)}/>:
         <Library key={kind} kind={kind} chats={chats} client={client} chat={chat.id} open={open} />}
        {kind === "files" && files && (
          <button type="button" onClick={files}>
            Все файлы с предпросмотром →
          </button>
        )}
      </div>
    </Modal>
  );
}
