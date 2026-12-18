"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Avatar } from "./appearance";
import { ChatIcon } from "./ChatIcon";
import { groupPhotoBucket, prepareGroupPhoto } from "./groupPhoto";
import { hub, notificationLabel, Modal, MessageMenu, MenuRow, SearchPanel, signal, status, usePeople, type ChatInfo, type Client, type Person } from "./Hub";
import type { Point } from "./chatInteractions";
import s from "./messenger.module.css";

type Base = { chat: ChatInfo; client: Client };
type Contact = Pick<Person,"id"|"name"> & Partial<Person>;
export function below(button: HTMLElement) {
  const r=button.getBoundingClientRect();
  return { x:r.left, y:r.bottom+5 };
}
export function failure(e: unknown) {
  return e && typeof e==="object" && "message" in e ? String(e.message) : "Не удалось выполнить действие";
}
export function FormActions({close,busy,disabled,danger,children,submit}:{
  close:()=>void;busy:boolean;disabled?:boolean;danger?:boolean;children:ReactNode;submit:()=>void;
}) {
  return <div className={s.formActions}>
    <button disabled={busy} onClick={close}>Отмена</button>
    <button disabled={busy||disabled} data-danger={danger} onClick={submit}>{busy?"Подождите…":children}</button>
  </div>;
}
function useAction() {
  const [error,fail]=useState("");
  const [busy,wait]=useState(false);
  async function run(action:()=>Promise<void>) {
    if(busy)return;
    wait(true); fail("");
    try { await action(); signal(); }
    catch(e){fail(failure(e))}
    finally {wait(false)}
  }
  return {busy,run,notice:error&&<small role="alert">{error}</small>};
}
async function change(client:Client,chat:string,op:string,fields:Record<string,unknown>={}) {
  const {error}=await client.rpc("workspace_group_action",{p_op:op,p_args:{chat,...fields}});
  if(error)throw error;
}

export function ChatOptions({inProfile,chat,client,chats,point,close,open,done}:Base & {
  inProfile?:boolean;  chats:ChatInfo[];point:Point;close:()=>void;open:(chat:string,id?:number)=>void;done:(gone:boolean)=>void;
}) {
  const [mode,set]=useState("");
  const [user,pick]=useState("");
  const people=usePeople(client,chat.id);
  const {run,busy,notice}=useAction();
  const group=chat.is_group;
  const labels:Record<string,string>={hide:"Удалить чат у меня",clear:"Очистить переписку",leave:"Выйти из группы",delete:"Удалить группу"};
  if(mode==="search")return <SearchPanel client={client} chat={chat.id} chats={chats} people={people} close={close} open={(id,m)=>{close();open(id,m)}}/>;
  if(!mode)return <MessageMenu label="Действия с чатом" point={point} close={close}>
    <div className={s.menuRows}>
      {!inProfile&&<MenuRow icon="search" action={()=>set("search")}>Найти в переписке</MenuRow>}
      <MenuRow icon="pin" action={()=>run(async()=>{
        const {error}=await client.rpc("workspace_chat_set_pin",{p_chat:chat.id,p_pinned:!chat.pinned_at});
        if(error)throw error;
        close();
      })}>{chat.pinned_at?"Открепить чат":"Закрепить чат"}</MenuRow>
      <MenuRow icon="clear" action={()=>set("clear")}>{labels.clear}</MenuRow>
      <hr/>
      {group?<>{(!chat.owner||chat.member_count!==1)&&<MenuRow icon="exit" danger action={()=>set("leave")}>{chat.owner?"Передать права и выйти":labels.leave}</MenuRow>}
        {chat.owner&&<MenuRow icon="trash" danger action={()=>set("delete")}>{labels.delete}</MenuRow>}</>:
        <MenuRow icon="trash" danger action={()=>set("hide")}>{labels.hide}</MenuRow>}
      {notice}
    </div>
  </MessageMenu>;
  const transfer=mode==="leave"&&chat.owner;
  return <Modal title={labels[mode]+"?"} close={close}>
    <strong>{chat.title}</strong>
    {mode==="delete"?<p>{chat.member_count===1&&"В группе остались только вы. "}Группа, вся переписка и закрытые обсуждения исчезнут у всех участников. Отменить удаление нельзя.</p>:
      mode==="leave"?<p>Вы потеряете доступ к группе и её обсуждениям.</p>:
      <p>История сообщений исчезнет только у вас. {mode==="hide"?"Чат вернётся при новом сообщении.":"У остальных участников переписка сохранится."}</p>}
    {transfer&&<label>Передать группу
      <select value={user} onChange={e=>pick(e.target.value)}>
        <option value="">Выберите владельца</option>
        {people.filter(p=>!p.owner).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>}
    {notice}
    <FormActions close={close} danger busy={busy} disabled={!!transfer&&!user}
      submit={()=>run(async()=>{await change(client,chat.id,mode,{user:user||null});done(mode!=="clear")})}>
      {transfer?"Передать и выйти":labels[mode]}
    </FormActions>
  </Modal>;
}

export function Sound({client,chat,point,close}:Base & {point:Point;close:()=>void}) {
  const {run,notice}=useAction();
  return <MessageMenu label="Уведомления чата" point={point} close={close}>
    <div className={s.menuRows}>
      <small>Сейчас · {notificationLabel(chat)}</small>
      {Object.entries({all:"Все сообщения",mentions:"Только упоминания",hour:"Без звука на час",day:"Без звука на сутки",off:"Отключить звук"}).map(([value,label])=>
        <MenuRow key={value} icon={value==="all"?"bell":value==="mentions"?"chat":"mute"}
          action={()=>run(async()=>{await hub(client,"alerts",{chat:chat.id,value});close()})}>{label}{(value===(chat.muted?"off":chat.silence_until&&Date.parse(chat.silence_until)>Date.now()?"temporary":chat.mentions_only?"mentions":"all"))&&" ✓"}</MenuRow>)}
      {notice}
    </div>
  </MessageMenu>;
}

export function PersonRow({client,p,children,me}: {client:Client;p:Contact;children?:ReactNode;me?:boolean}) {
  return <div className={s.memberRow}>
    <Avatar name={p.name} path={p.avatar} client={client}/>
    <div><strong>{p.name}{me?" (вы)":""}</strong>
      <small>{[p.owner?"Владелец":p.admin?"Модератор":"",p.online!==undefined?status(p as Person):""].filter(Boolean).join(" · ")}</small>
    </div>{children}
  </div>;
}
export function MemberPicker({people,client,chosen,set}: {
  people:Contact[];client:Client;chosen:string[];set:(ids:string[])=>void;
}) {
  const [term,filter]=useState("");
  const list=people.filter(p=>p.name.toLowerCase().includes(term.trim().toLowerCase()));
  return <>
    {people.length>6&&<input type="search" placeholder="Поиск по имени" value={term} onChange={e=>filter(e.target.value)}/>}
    <div className={s.memberList}>
      {list.map(p=><label key={p.id}>
        <PersonRow client={client} p={p}>
          <input type="checkbox" checked={chosen.includes(p.id)} aria-label={p.name}
            onChange={e=>set(e.target.checked?[...chosen,p.id]:chosen.filter(id=>id!==p.id))}/>
        </PersonRow>
      </label>)}
      {!list.length&&<small>Нет доступных участников</small>}
    </div>
  </>;
}

export function EditGroup({client,chat,user,close}:Base & {user:string;close:()=>void}){
  const [title,T]=useState(chat.title);
  const [description,D]=useState<string>();
  const [photo,P]=useState<File>();
  const [error,fail]=useState("");
  const {busy,run,notice}=useAction();
  useEffect(()=>{
    const abort=new AbortController();
    void client.rpc("workspace_chat_group",{p_chat:chat.id}).abortSignal(abort.signal).then(({data,error})=>{
      if(abort.signal.aborted)return;
      if(error||!data)fail("Не удалось загрузить описание");
      else D(data.description??"");
    });
    return ()=>abort.abort();
  },[chat.id,client]);
  async function save(){
    let path;
    if(photo){
      const blob=await prepareGroupPhoto(photo);
      path="groups/"+user+"/"+crypto.randomUUID()+".jpg";
      const {error}=await client.storage.from(groupPhotoBucket).upload(path,blob,{upsert:false});
      if(error)throw error;
    }
    try { await change(client,chat.id,"edit",{title,description,photo:path}); }
    catch(e){if(path)await client.storage.from(groupPhotoBucket).remove([path]);throw e}
    close();
  }
  return <Modal title="Изменить группу" close={close}>
    <label>Название<input value={title} maxLength={100} onChange={e=>T(e.target.value)}/></label>
    <label>Описание<textarea value={description??""} disabled={description===undefined} maxLength={400} onChange={e=>D(e.target.value)}/></label>
    <label>Новое фото<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>P(e.target.files?.[0])}/></label>
    {error||notice}
    <FormActions busy={busy} close={close} disabled={description===undefined||!title.trim()} submit={()=>run(save)}>Сохранить</FormActions>
  </Modal>;
}

export function Roster({client,chat,people,user}: Base & {people:Person[];user:string}) {
  const [directory,setDirectory]=useState<Contact[]>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [mode,set]=useState("");
  const [target,choose]=useState<{id:string;point:Point}>();
  const [term,filter]=useState("");
  const [admins,onlyAdmins]=useState(false);
  const {run,busy,notice}=useAction();
  const manager=chat.owner||chat.moderator;
  const member=people.find(p=>p.id===target?.id);
  function close(){set("");choose(undefined);setSelected([])}
  const add=()=>run(async()=>{
    const {data,error}=await client.rpc("workspace_chat_directory");
    if(error)throw error;
    setDirectory(data as Contact[]);set("add");
  });
  const label=mode==="transfer"?"Передать права владельца":mode==="remove"?"Исключить из группы":member?.admin?"Снять роль модератора":"Назначить модератором";
  const matches=people.filter(p=>(!admins||p.owner||p.admin)&&p.name.toLowerCase().includes(term.trim().toLowerCase()));
  return <div className={s.roster} role="tabpanel">
    <div className={s.tools}>
      <input placeholder="Поиск участников" type="search" value={term} onChange={e=>filter(e.target.value)}/>
      <button aria-pressed={admins} onClick={()=>onlyAdmins(!admins)}>Администраторы</button>
      {manager&&<button disabled={busy} onClick={add}><ChatIcon name="invite"/>Добавить участников</button>}
    </div>
    {!mode&&notice}
    <div className={s.memberList}>
      {matches.map(p=><PersonRow p={p} key={p.id} me={p.id===user} client={client}>
        {manager&&p.id!==user&&!p.owner&&(!p.admin||chat.owner)&&
          <button aria-label={"Управление · "+p.name} onClick={e=>choose({id:p.id,point:below(e.currentTarget)})}><ChatIcon name="more"/></button>}
      </PersonRow>)}
      {!matches.length&&<small>{people.length?"Никого не нашли":"Загрузка…"}</small>}
    </div>
    {mode==="add"?<Modal title="Добавить участников" close={close}>
      <MemberPicker client={client} people={directory.filter(p=>p.id!==user&&!people.some(m=>m.id===p.id))} chosen={selected} set={setSelected}/>
      {notice}
      <FormActions busy={busy} disabled={!selected.length} close={close} submit={()=>run(async()=>{
        await change(client,chat.id,"add",{members:selected});close();
      })}>Добавить · {selected.length}</FormActions>
    </Modal>:member&&target&&(mode?<Modal title={label+"?"} close={close}>
      <PersonRow p={member} client={client}/>
      {mode==="transfer"&&<p>Вы станете обычным участником. Новый владелец сможет удалить группу.</p>}
      {mode==="remove"&&<p>Сотрудник потеряет доступ к группе и её закрытым обсуждениям.</p>}
      {notice}
      <FormActions busy={busy} danger={mode!=="role"} close={close} submit={()=>run(async()=>{
        await change(client,chat.id,mode,{user:member.id,enabled:!member.admin});close();
      })}>{label}</FormActions>
    </Modal>:<MessageMenu label="Управление участником" point={target.point} close={close}>
      <div className={s.menuRows}>
        {chat.owner&&<><MenuRow icon="check" action={()=>set("role")}>{label}</MenuRow>
          <MenuRow icon="forward" action={()=>set("transfer")}>Передать права владельца</MenuRow><hr/></>}
        <MenuRow icon="exit" danger action={()=>set("remove")}>Исключить из группы</MenuRow>
      </div>
    </MessageMenu>)}
  </div>;
}
