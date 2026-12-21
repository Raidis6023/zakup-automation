"use client";

import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {LinkedTask} from "../tasks/TaskComposer";
import {stages, type Stage} from "../tasks/crm";
import {Avatar} from "./appearance";
import {EmojiText,MessageText} from "./Emoji";
import {ChatIcon} from "./ChatIcon";
import {Modal, type Client, type Person} from "./Hub";
import {MemberPicker, FormActions, failure, PersonRow} from "./GroupSettings";
import {discussion, objectPath, ObjectPicker, topicPath, type Topic} from "./DiscussionLinks";
import s from "./messenger.module.css";

type Context={client:Client;user:string;chat:string;people:Person[]};
type Source={id:number;body:string;file_name?:string|null};
type Quote={author:string;created:string;body:string};
type Post=Quote & {id:number;options?:string[];choice?:number;votes?:Record<number,number>};
type Page={quote:Quote|null;posts:Post[];first_unread?:number};
type RelatedTask={id:string;number:number;status:Stage};
const time=(date:string)=>new Date(date).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});
const replies=(n:number)=>n+" "+(n%100>=11&&n%100<=14?"ответов":n%10===1?"ответ":n%10>=2&&n%10<=4?"ответа":"ответов");
const event="panda-topics";
const refresh=()=>window.dispatchEvent(new Event(event));

export function useTopics(client:Client,chat:string,user?:string){
  const [topics,set]=useState<Topic[]>();
  const [error,fail]=useState("");
  useEffect(()=>{
    if(!chat)return;
    let request:AbortController|undefined;
    async function load(){
      if(document.hidden)return;
      request?.abort();
      const abort=request=new AbortController();
      try{
        const data=await discussion<Topic[]>(client,"list",{chat},abort.signal);
        if(!abort.signal.aborted){
          set(data);fail("");
          if(user)try{
            const prefix="panda-topic:"+user+":"+chat+":";
            const allowed=new Set(data.map(t=>prefix+t.id));
            for(const key of Object.keys(sessionStorage)){
              if(key.startsWith(prefix)&&!allowed.has(key))sessionStorage.removeItem(key);
            }
          }catch{/* storage disabled */}
        }
      }catch(e){if(!abort.signal.aborted)fail(failure(e))}
    }
    void load();
    const timer=setInterval(load,5000);
    window.addEventListener("focus",load);
    window.addEventListener(event,load);
    return ()=>{request?.abort();clearInterval(timer);window.removeEventListener("focus",load);window.removeEventListener(event,load)};
  },[client,chat,user]);
  return {topics:topics??[],loading:!topics&&!error,error};
}

function Stack({client,people,ids}:{client:Client;people:Person[];ids:string[]}){
  return <span className={s.topicStack}>
    {ids.slice(0,3).map(id=>{
      const p=people.find(person=>person.id===id);
      return <Avatar key={id} client={client} name={p?.name||"Сотрудник"} path={p?.avatar}/>;
    })}
  </span>;
}

export function TopicEntry({items,open,client,people}:{
  items:Topic[];open:(id:string)=>void;client:Client;people:Person[];
}){
  return items.length?<>{items.map(t=>
    <button type="button" key={t.id} aria-description={t.title} className={s.topicLink} data-linked="true" onClick={()=>open(t.id)}>
      <Stack client={client} people={people} ids={t.members}/><ChatIcon name="lock"/>
      {t.result?"Решение":t.count?replies(t.count):"В обсуждение"}
      {!!t.unread&&<b>{t.unread}</b>}<span>›</span>
  </button>)}</>:null;
}

export function TopicList({client,chat,open}:{client:Client;chat:string;open:(id:string)=>void}){
  const {topics,error,loading}=useTopics(client,chat);
  const [filter,set]=useState("all");
  const list=topics.filter(t=>filter==="all"||(filter==="active"?!t.result:filter==="unread"?t.unread:t.result));
  return <div className={s.roster} role="tabpanel">
    <div className={s.tools}>{Object.entries({all:"Все",active:"Активные",unread:"Новые",done:"Завершённые"}).map(([id,title])=>
      <button key={id} aria-pressed={filter===id} onClick={()=>set(id)}>{title}</button>)}</div>
    {error||loading||!list.length?<small>{error||(loading?"Загрузка…":"Здесь пока нет обсуждений")}</small>:
      list.map(t=><button key={t.id} className={s.hit} onClick={()=>open(t.id)}>
        <strong>{t.title}</strong>
        <small>{t.members.length} чел. · {replies(t.count)}{t.unread?" · Новых "+t.unread:""}</small>
        {t.result&&<span>Решение · {t.result}</span>}
      </button>)}
  </div>;
}

export function TopicMembers({client,chat,user,people,source,topic,close,open}:Context & {
  source?:Source;topic?:Topic;close:()=>void;open:(id:string)=>void;
}){
  const [title,T]=useState((source?.body||source?.file_name||"Обсуждение").replace(/\s+/g," ").slice(0,70));
  const [chosen,pick]=useState(topic?.members.filter(id=>id!==user)??[]);
  const [kind,K]=useState(""),[value,V]=useState(""),[label,L]=useState("");
  const [busy,wait]=useState(false),[error,fail]=useState("");
  const path=objectPath(kind,value);
  const manage=!topic||topic.creator===user;
  const others=people.filter(p=>p.id!==user);
  const removed=topic?.members.filter(id=>id!==user&&!chosen.includes(id)).length;
  async function save(){
    wait(true);
    try{
      const res=await discussion<{id:string}>(client,topic?"members":"create",{
        chat,topic:topic?.id,source:source?.id,title,members:chosen,path,
        object:kind+" · "+(label.trim()||value.trim()).slice(0,90),
      });
      refresh();close();open(res.id);
    }catch(e){fail(failure(e));wait(false)}
  }
  return <Modal title={topic?"Участники обсуждения":"Новое обсуждение"} close={close}>
    {!topic&&<label>Тема<input autoFocus value={title} onChange={e=>T(e.target.value)} maxLength={120}/></label>}
    {manage?<><small>Вместе с вами · {chosen.length+1} из {people.length}</small>
      <MemberPicker people={others} client={client} chosen={chosen} set={pick}/>
      {!topic&&<ObjectPicker kind={kind} choose={K} value={value} change={V} label={label} name={L}/>}
      <small><ChatIcon name="lock"/> Вы уже участвуете. История ветки видна только вам и выбранным коллегам.</small>
      {!!removed&&<small>Потеряют доступ к переписке · {removed}</small>}
      {error&&<small role="alert">{error}</small>}
      <FormActions busy={busy} close={close} disabled={!topic&&(!chosen.length||!title.trim()||!!kind&&!path)} submit={save}>
        {topic?"Сохранить состав":"Создать обсуждение"}
      </FormActions></>:people.filter(p=>topic.members.includes(p.id)).map(p=><PersonRow key={p.id} client={client} p={p} me={p.id===user}/>)}
  </Modal>;
}

function TopicForm({mode,topic,close,submit,busy,error}:{
  mode:string;topic:Topic;close:()=>void;submit:(args:Record<string,unknown>)=>void;busy:boolean;error:string;
}){
  const poll=mode==="poll", publish=mode==="publish";
  const [value,V]=useState(publish?topic.result||"":"");
  const [options,O]=useState(["",""]);
  const filled=options.map(o=>o.trim()).filter(Boolean);
  return <Modal title={poll?"Новый опрос":publish?"Итог для группы":"Подвести итог"} close={close}>
    <label>{poll?"Вопрос":publish?"Сообщение в общий чат":"Решение"}
      <textarea autoFocus rows={poll?2:4} maxLength={poll?250:3000} value={value} onChange={e=>V(e.target.value)}/>
    </label>
    {poll?<>{options.map((o,i)=><input key={i} maxLength={120} placeholder={"Вариант "+(i+1)} value={o}
      onChange={e=>O(options.map((x,j)=>i===j?e.target.value:x))}/>)}
      {options.length<10&&<button onClick={()=>O([...options,""])}>+ Вариант</button>}</>:
      <small>{publish?"Вся группа увидит заголовок «Итог обсуждения» и этот текст. Состав и ответы останутся закрытыми.":
        "Решение останется в ветке. Поделиться им с группой можно отдельно."}</small>}
    {error&&<small role="alert">{error}</small>}
    <FormActions busy={busy} close={close} disabled={!value.trim()||poll&&filled.length<2} submit={()=>submit({value,options:poll?filled:undefined})}>
      {poll?"Начать опрос":publish?"Опубликовать итог":"Завершить обсуждение"}
    </FormActions>
  </Modal>;
}

export function DiscussionPane({client,chat,user,people,topic,wide,expand,close,jump}:Context & {
  topic:Topic;wide:boolean;expand:()=>void;close:()=>void;jump:()=>void;
}){
  const draftKey="panda-topic:"+user+":"+chat+":"+topic.id;
  const [mode,M]=useState(""),[draft,setDraft]=useState(()=>{try{return sessionStorage.getItem(draftKey)||""}catch{return ""}}),[error,fail]=useState("");
  function D(value:string){
    setDraft(value);
    try{if(value)sessionStorage.setItem(draftKey,value);else sessionStorage.removeItem(draftKey)}catch{/* tab only */}
  }
  const sentViews=useRef(new Set<number>());
  const firstPage=useRef(true);
  const input=useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(()=>{input.current?.focus({preventScroll:true})},[]);
  const [busy,wait]=useState(false),[page,P]=useState<Page>(),[tasks,A]=useState<RelatedTask[]>([]);
  const [version,bump]=useState(0),[older,more]=useState(false);
  const scroller=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  const anchor=useRef(0);
  const id=topic.id, creator=topic.creator===user;
  const person=(uid:string)=>people.find(p=>p.id===uid);
  const name=(uid:string)=>uid===user?"Вы":person(uid)?.name||"Сотрудник";
  const last=page?.posts.at(-1)?.id;
  const first=page?.posts[0]?.id;
  const unread=topic.unread;
  useEffect(()=>{
    const abort=new AbortController();
    let loading=false;
    async function load(){
      if(document.hidden||loading)return;
      loading=true;
      try{
        const data=await discussion<Page>(client,"view",{chat,topic:id},abort.signal);
        // Load the intervening pages without sending any receipts.
        let pageSize=data.posts.length;
        while(firstPage.current && data.first_unread && data.posts[0]?.id>data.first_unread && !abort.signal.aborted){
          const cursor=data.posts[0].id;
          const earlier=await discussion<Page>(client,"view",{chat,topic:id,post:cursor},abort.signal);
          pageSize=earlier.posts.length;
          if(!pageSize || earlier.posts[0].id>=cursor)break;
          data.posts.unshift(...earlier.posts);
        }
        if(!abort.signal.aborted&&firstPage.current){firstPage.current=false;more(pageSize===100)}
        if(abort.signal.aborted)return;
        P(prev=>{
          if(!prev||!data.posts.length)return data;
          const head=prev.posts.filter(p=>p.id<data.posts[0].id);
          if(head.length && !prev.posts.some(p=>p.id===data.posts[0].id))return data;
          return {...data,posts:head.concat(data.posts)};
        });
        if(data.posts.length<100)more(false);
      }catch(e){if(!abort.signal.aborted){if((e as {code?:string}).code==="42501"){D("");P(undefined)} fail(failure(e));refresh()}}
      finally{loading=false}
    }
    void load();
    const timer=setInterval(load,4000);
    window.addEventListener("focus",load);
    return ()=>{abort.abort();clearInterval(timer);window.removeEventListener("focus",load)};
  },[client,chat,id,version,unread,topic.updated]);
  // Focus alone is not a receipt. Only acknowledge actual visible posts.
  useEffect(()=>{
    const el=scroller.current;
    if(!el||!page||!unread)return;
    let busy=false;
    const check=async()=>{
      if(busy||document.hidden||!document.hasFocus()||document.querySelector("dialog[open]"))return;
      const bounds=el.getBoundingClientRect();
      if(!bounds.height||!bounds.width)return;
      const visible=Array.from(el.querySelectorAll<HTMLElement>("[data-post]")).filter(node=>{
        const row=node.getBoundingClientRect();
        return Math.min(bounds.bottom,row.bottom,window.innerHeight)-Math.max(bounds.top,row.top,0)>=Math.min(32,row.height)&&row.height>0;
      }).map(node=>Number(node.dataset.post)).filter(post=>!sentViews.current.has(post)).slice(0,100);
      if(!visible.length&&page.posts.length)return;
      busy=true;
      try{
        await discussion(client,"view",{chat,topic:id,visible});
        visible.forEach(post=>sentViews.current.add(post));
        refresh();
      }catch{/* retry only while still visible */}finally{busy=false}
    };
    const timer=setInterval(check,850);
    return ()=>clearInterval(timer);
  },[client,chat,id,unread,page]);
  useEffect(()=>{
    const abort=new AbortController();
    async function load(){
      if(document.hidden)return;
      const {data,error}=await client.rpc("workspace_discussion_tasks",{p_topic:id}).abortSignal(abort.signal);
      if(!abort.signal.aborted&&!error&&Array.isArray(data))A(data);
    }
    void load();
    window.addEventListener("focus",load);
    const timer=setInterval(load,30000);
    return ()=>{abort.abort();clearInterval(timer);window.removeEventListener("focus",load)};
  },[client,id,mode]);
  useLayoutEffect(()=>{
    const el=scroller.current;
    if(!el)return;
    if(anchor.current){el.scrollTop+=el.scrollHeight-anchor.current;anchor.current=0}
    else if(follow.current){
      const target=page?.first_unread&&el.querySelector<HTMLElement>('[data-post="'+page.first_unread+'"]');
      if(target && !sentViews.current.size){el.scrollTop+=target.getBoundingClientRect().top-el.getBoundingClientRect().top-10}
      else el.scrollTop=el.scrollHeight;
    }
  },[first,last,topic.result]);
  async function earlier(){
    wait(true);
    try{
      const data=await discussion<Page>(client,"view",{chat,topic:id,post:first});
      anchor.current=data.posts.length?scroller.current?.scrollHeight||0:0;
      P(prev=>prev&&({...prev,posts:[...data.posts,...prev.posts]}));
      more(data.posts.length===100);
    }catch(e){fail(failure(e))}finally{wait(false)}
  }
  async function act(op:string,args:Record<string,unknown>={}){
    if(busy)return;
    wait(true);fail("");
    try{
      await discussion(client,op,{chat,topic:id,...args});
      if(op==="reply")D("");
      if(op!=="vote")follow.current=true;
      M("");refresh();bump(n=>n+1);
    }catch(e){fail(failure(e))}finally{wait(false)}
  }
  const dismiss=()=>{M("");fail("")};
  return <aside aria-label="Обсуждение" className={s.topicPane}>
    <header>
      <button aria-label="Назад в группу" onClick={close}><ChatIcon name="back"/></button>
      <div><small><ChatIcon name="threads"/> Обсуждение</small><strong aria-description={topic.title}>{topic.title}</strong></div>
      <button aria-label={wide?"Свернуть обсуждение":"Развернуть обсуждение"} onClick={expand}>
        <ChatIcon name={wide?"collapse":"expand"}/>
      </button>
      <button aria-label="Закрыть обсуждение" onClick={close}><ChatIcon name="close"/></button>
    </header>
    <div className={s.topicPeople}>
      <button onClick={()=>M("members")}><Stack client={client} people={people} ids={topic.members}/>Участники · {topic.members.length}</button>
      {creator&&<button onClick={()=>M("members")}><ChatIcon name="invite"/>Пригласить</button>}
    </div>
    <div className={s.topicScroll} ref={scroller} onScroll={e=>{
      const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<56;
    }}>
      {page?.quote?<button className={s.sourceQuote} onClick={jump} aria-description="Перейти к исходному сообщению">
        <strong>{name(page.quote.author)} · {time(page.quote.created)} <ChatIcon name="reply"/></strong>
        <EmojiText text={page.quote.body}/>
      </button>:<small>{page?"Исходное сообщение недоступно":error||"Загрузка…"}</small>}
      {topic.path&&<a href={topic.path.replace(/^\/(orders|registry)(?=[/?]|$)/, "/ved/$1")} className={s.topicObject}><ChatIcon name="link"/>{topic.object} ↗</a>}
      {older&&<button disabled={busy} onClick={earlier}>{page?.first_unread&&first&&page.first_unread<first?"Выше есть непрочитанные · Загрузить ответы":"Показать предыдущие ответы"}</button>}
      {page&&!page.posts.length&&<small>Обсуждение открыто. Ответы видны только участникам этой ветки.</small>}
      {page?.posts.map(p=><article key={p.id} data-post={p.id} className={s.topicPost}>
        <Avatar name={name(p.author)} path={person(p.author)?.avatar} client={client}/>
        <div><strong>{name(p.author)}</strong><time aria-description={new Date(p.created).toLocaleString("ru-RU")}>{time(p.created)}</time>
          <div><MessageText large={null} text={p.body}/></div>
          {p.options?.map((option,i)=><button key={i} disabled={!!topic.result||busy} aria-pressed={p.choice===i+1}
            onClick={()=>act("vote",{post:p.id,choice:i+1})}>{option}<b>{p.votes?.[i+1]||0}</b></button>)}
        </div>
      </article>)}
      {topic.result&&<div className={s.sourceQuote}><strong>Решение</strong><MessageText large={null} text={topic.result}/>
        <small>{topic.published?"Итог опубликован в группе":"Видно только участникам ветки"}</small></div>}
      {tasks.map(task=><a className={s.topicObject} key={task.id} href={"/tasks?task="+task.id}>
        <ChatIcon name="task"/>Задача №{task.number} · {stages[task.status]} ↗
      </a>)}
    </div>
    {error&&!mode&&<small role="alert">{error}</small>}
    <footer>
      {creator&&(topic.result?
        <>{!topic.published&&<button onClick={()=>M("publish")}><ChatIcon name="send"/>Поделиться итогом</button>}
          <button disabled={busy} onClick={()=>act("reopen")}>Возобновить</button></>:
        <button onClick={()=>M("resolve")}><ChatIcon name="check"/>Подвести итог</button>)}
      <button onClick={()=>M("task")}><ChatIcon name="task"/>Создать задачу</button>
    </footer>
    {!topic.result&&<form className={s.topicCompose} onSubmit={e=>{e.preventDefault();if(draft.trim())void act("reply",{value:draft})}}>
        <strong className={s.recipient}><ChatIcon name="lock"/> Только ветка · {topic.members.length} чел.</strong>
      <textarea ref={input} rows={1} maxLength={4000} disabled={busy} value={draft} placeholder="Ответить в обсуждении"
        onChange={e=>D(e.target.value)} onKeyDown={e=>{
          if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}
        }}/>
      <button type="button" aria-label="Создать опрос" onClick={()=>M("poll")}><ChatIcon name="poll"/></button>
      <button disabled={!draft.trim()||busy} type="submit" aria-label="Отправить в обсуждение"><ChatIcon name="send"/></button>
    </form>}
    {mode==="members"?<TopicMembers topic={topic} client={client} chat={chat} user={user} people={people} close={dismiss} open={dismiss}/>:
     mode==="task"?<LinkedTask link={{path:topicPath(topic),label:"Закрытое обсуждение",participantIds:topic.members}} onClose={dismiss}/>:
     mode&&<TopicForm mode={mode} topic={topic} close={dismiss} submit={args=>act(mode,args)} busy={busy} error={error}/>}
  </aside>;
}
