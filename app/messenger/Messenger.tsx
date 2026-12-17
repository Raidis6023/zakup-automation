"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { createClient } from "@/lib/supabase/client";
import { Modal, MessageOptions, SearchPanel, Schedule, ThreadPanel, defaults, hub, kinds, status, usePeople, type ChatInfo, type Extra, type Preferences } from "./Hub";
import { Recorder, Voice } from "./Voice";
import { orderNumber } from "./discussion";
import { MessageTask } from "../tasks/TasksBoard";
import CloseButton from "../ui/CloseButton";
import { ChatIcon } from "./ChatIcon";
import { ChatProfile } from "./ChatProfile";
import { chatTimestamp, mentionAt, insertMention, type Point } from "./chatInteractions";
import { Avatar, Expressions, Sticker, type StickerId } from "./appearance";
import { attachmentKind, attachmentLimit, bucket, chatAttachmentKind, createMessageRequestId, uploadAttachment, type DraftAttachment } from "./attachment";
import { ChatAttachment, LocalAttachment } from "./AttachmentPreview";
import { EmojiText, MessageText } from "./Emoji";
import { largeMessageEmoji } from "./emojiText";
import { below, ChatOptions } from "./GroupSettings";
import { useTopics, TopicList, TopicEntry, TopicMembers, DiscussionPane } from "./Discussions";
import NewChat from "./NewChat";
import { allReactions, rememberReaction, MessageActions, type Reaction } from "./MessageActions";
import { clipboardPhoto, readDraft, saveDraft, type Draft, type Quote } from "./composeDraft";
import { messengerChanged, messengerViewed } from "./notifications";
import ChatWallpaper from "./ChatWallpaper";
import { useChatWallpaper } from "./chat-wallpaper-preferences";
import styles from "./messenger.module.css";

type Chat = ChatInfo & {
  id: string;
  title: string;
  is_group: boolean;
  member_count: number;
  topic_unread?: boolean;
  preview: string | null;
  preview_sender?: string | null;
  preview_sticker?: StickerId | null;
  last_at: string | null;
  unread: number;
  avatar_path?: string | null;
  muted?: boolean;
  pinned_at?: string | null;
  group_avatar?: string | null;
};

type Message = Extra & {
  id: number;
  sender_id: string | null;
  sender_name: string;
  body: string;
  file_name: string | null;
  file_path: string | null;
  file_as_document?: boolean;
  file_size?: number | null;
  created_at: string;
  request_id?: string;
  sticker?: StickerId | null;
  avatar_path?: string | null;
  quote?: Quote | null;
  reactions?: Reaction[];
};
type Outgoing = { album?: string; rest?: Outgoing[]; request: string; body: string; attachment: DraftAttachment | null; sticker: StickerId | null; quote: Quote | null };
type Reader = { last_read: number; joined_after: number };
type Thread = { messages: Message[]; readers: Reader[]; first_unread: number | null; last_read: number; has_older: boolean; has_newer: boolean };
type PageOptions = { before?: number; after?: number; target?: number; open?: boolean };
type Snapshot = { profile?: {state:string;note?:string}; user_id: string; chats: Chat[] };
type Client = ReturnType<typeof createClient>;

const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" });
const shortDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const glyphs = {
  search: "M20 20l-4.3-4.3M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z",
  add: "M12 5v14M5 12h14",
  back: "m14 6-6 6 6 6",
  chat: "M17 7V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2m3-7h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2v3l-4-3h-5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z",
  attach: "M20.5 11.5l-8.3 8.3a5 5 0 0 1-7.1-7.1l9.1-9.1a3.3 3.3 0 0 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8",
  expressions: "M13 21H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7m-8 8 8-8h-5a3 3 0 0 0-3 3v5M8 8h.01M15 8h.01M8 12c1 1.5 2.6 2 4.2 1.3",
  photo: "M3 6h18v13H3zm3 10 4-4 3 3 2-2 3 3M7.5 9.5h.01",
  panel: "M3 5h18v14H3zM15 5v14",
  file: "M6 3h8l4 4v14H6zm8 0v5h4M9 13h6m-6 4h6",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0",
  bellOff: "M10 20a2 2 0 0 0 4 0M6.3 6.3C6 7 6 7.5 6 8c0 7-3 7-3 9h14m2.6-1.4C18.6 14.7 18 12.8 18 8a6 6 0 0 0-8.3-5.5M3 3l18 18",
  pin: "M9 3h6m-5 0v6l-3 3v2h10v-2l-3-3V3m-2 11v7",
};

function Icon({ name }: { name: keyof typeof glyphs }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={glyphs[name]} /></svg>;
}

function Delivery({ read, delivered }: { read: number; delivered:boolean }) {
  const title = read ? "Прочитано · " + read : delivered ? "Доставлено" : "Отправлено";
  return <span className={styles.delivery} data-read={Boolean(read)} aria-label={title} title={title} role="img">
    <svg viewBox="0 0 24 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m2 8 4 4 9-9" />
      {(read > 0 || delivered) && <path d="m8 8 4 4 9-9" />}
    </svg>
  </span>;
}

function mergeMessages(current: Message[], page: Message[]) {
  const merged = new Map(current.map(message => [message.id, message]));
  for (const message of page) merged.set(message.id, message);
  return [...merged.values()].sort((first, second) => first.id - second.id);
}

function quoteFor(message: Message): Quote {
  return { id: message.id, name: message.sender_name, text: (message.sticker ? "Стикер" : message.body || message.file_name || "Сообщение").slice(0, 180) };
}

function QuoteCard({ quote, onJump }: { quote: Quote; onJump: (id: number) => void }) {
  return <button type="button" className={styles.quoteCard} onClick={() => onJump(quote.id)}>
    <strong>{quote.name}</strong><span><EmojiText text={quote.text} /></span>
  </button>;
}

function Conversation({ chats, prefs, onQuick, detailsOpen, setDetailsOpen, openChat, onOptions, chat, userId, client, savedFile, savedDraft, onDraftChange, onFileChange, onBack, onChanged }: {
  chats:Chat[]; prefs:Preferences; onQuick:(emoji:string)=>void; detailsOpen:boolean; setDetailsOpen:(value:boolean)=>void; openChat:(id:string,message?:number,topic?:string)=>void; onOptions:(point:Point)=>void; chat: Chat; userId: string; client: Client; savedFile?: DraftAttachment[]; savedDraft?: Draft;
  onDraftChange: (draft: Draft) => void; onFileChange: (file: DraftAttachment[]) => void;
  onBack: () => void; onChanged: () => void;
}) {
  const [menu,setMenu]=useState<Message|null>(null);
  const [point,anchor]=useState<Point>({x:0,y:0});
  const [selection,select]=useState<number[]>([]);
  const [mention,matchMention]=useState<ReturnType<typeof mentionAt>>(null);
  const [highlight,focusMention]=useState(0);
  const [resume]=useState(()=>chat.manual?chat.resume:undefined);
  const [hadMarker]=useState(!!chat.manual);
  function showMenu(message:Message,position:Point){anchor(position);setMenu(message)}
  function toggleSelected(id:number){select(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id])}
  const [formatting, showFormat]=useState(false);
  const [recording, record]=useState(false);
  const [schedule, plan]=useState(false);
  const moreFiles=savedFile?.slice(1)??[];
  const people=usePeople(client,chat.id);
  const peers=people.filter(p=>p.id!==userId);
  const typing=peers.find(p=>p.typing);
  const pulseTime=useRef(0);
  const pulse=useCallback((recording=false)=>{
    if(!recording&&Date.now()-pulseTime.current<2500)return;
    pulseTime.current=Date.now();
    void hub(client,'pulse',{chat:chat.id,recording}).catch(()=>{});
  },[client,chat.id]);
  const readOnly=chat.kind==="channel"&&!chat.owner&&!chat.moderator;

  const [discussion, setDiscussion] = useState<Message | "search" | null>(null);
  const [taskMessage, setTaskMessage] = useState<Message | null>(null);
  const linked = Number(useSearchParams().get("message"));
  const targetId = Number.isSafeInteger(linked) && linked > 0 ? linked : resume;
  const wallpaper = useChatWallpaper(userId);
  const [messages, setMessages] = useState<Message[]>([]);
  const [readers, setReaders] = useState<Reader[]>([]);
  const [outgoing, setOutgoing] = useState<Outgoing | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [expressions, setExpressions] = useState(false);
  const topicId=useSearchParams().get("topic");
  const [creatingTopic,createTopic]=useState<Message>();
  const [browseTopics,browse]=useState(false);
  const [wideTopic,widen]=useState(false);
  const {topics,loading:loadingTopics,error:topicError}=useTopics(client,chat.is_group?chat.id:"");
  const activeTopic=topics.find(t=>t.id===topicId);
  const fresh=topics.reduce((count,t)=>count+t.unread,0);
  function showTopic(id:string){browse(false);widen(false);openChat(chat.id,undefined,id)}
  const [files, setFiles] = useState(false);
  const suggestions=mention?peers.filter(p=>p.name&&p.name.toLocaleLowerCase("ru").split(/\s+/).some(part=>part.startsWith(mention.query))):[];
  function updateMention(field:HTMLTextAreaElement){
    const found=field.selectionStart===field.selectionEnd?mentionAt(field.value,field.selectionStart):null;
    matchMention(found);focusMention(0);
    if(found)setExpressions(false)
  }
  function pickMention(name:string){
    if(!mention)return;
    const inserted=insertMention(body,mention.start,mention.end,name);
    if(inserted.text.length>4000){setActionError("Сообщение не может быть длиннее 4000 символов.");return}
    changeDraft({body:inserted.text,quote});matchMention(null);
    requestAnimationFrame(()=>{textarea.current?.focus();textarea.current?.setSelectionRange(inserted.caret,inserted.caret)});
  }
  useLayoutEffect(()=>{
    if(mention)document.getElementById("participant-"+highlight)?.scrollIntoView({block:"nearest"});
  },[highlight,mention]);
  const [loaded, setLoaded] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const [unreadBoundary, setUnreadBoundary] = useState<number | null>(null);
  const [focusMessage, setFocusMessage] = useState<{ id: number; initial?: boolean } | null>(null);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [reactingTo, setReactingTo] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [actionError, setActionError] = useState("");
  const draftKey = "panda-messenger-draft:" + userId + ":" + chat.id;
  const [draft, setDraft] = useState(() => savedDraft ?? readDraft(draftKey));
  const file=savedFile?.[0]??null;
  const [dropZone, setDropZone] = useState<"document" | "photo" | null>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const { body, quote } = draft;
  function changeDraft(next: Draft) {
    if(!next.body)matchMention(null);
    onDraftChange(next);
    setDraft(next);
    saveDraft(draftKey, next);
  }
  function changeFile(next: DraftAttachment | null) {
    onFileChange(next?[next]:[]);
  }
  const [sending, setSending] = useState(false);
  const [downloading, setDownloading] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const threadContent = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const alreadyUploaded = useRef<string | null>(null);
  const scrolledToEnd = useRef(true);
  const lastRead = useRef(0);
  const marking = useRef(false);
  const initialPage = useRef(true);
  const historic = useRef(false);
  const latestShown = useRef<number | null>(null);
  const historyVersion = useRef(0);
  const paging = useRef(false);

  const setPosition = useCallback((bottom: boolean) => {
    scrolledToEnd.current = bottom;
    setAtEnd(bottom);
    window.dispatchEvent(new CustomEvent(messengerViewed, { detail: bottom ? chat.id : null }));
  }, [chat.id]);

  const setMoreRecent = useCallback((value: boolean) => {
    historic.current = value;
    setHasNewer(value);
  }, []);

  const markLatest = useCallback(() => {
    const id = latestShown.current;
    if (!list.current?.getClientRects().length || files || historic.current || !scrolledToEnd.current || !id || id <= lastRead.current
      || marking.current || document.hidden || !document.hasFocus()) return;
    marking.current = true;
    void Promise.resolve(client.rpc("workspace_chat_mark_read", { p_chat: chat.id, p_message: id })).then(result => {
      if (!result.error) {
        lastRead.current = Math.max(lastRead.current, id);
        onChanged();
      }
    }).finally(() => { marking.current = false; });
  }, [chat.id, client, files, onChanged]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent(messengerViewed, { detail: files ? null : chat.id }));
    return () => { window.dispatchEvent(new CustomEvent(messengerViewed, { detail: null })); };
  }, [chat.id, files]);

  const history = useCallback(async (options: PageOptions = {}, signal?: AbortSignal) => {
    const query = client.rpc("workspace_messenger_hub", {p_op:"page",p_args:{chat:chat.id, files, ...options}});
    return await (signal ? query.abortSignal(signal) : query);
  }, [chat.id, client, files]);

  useEffect(() => {
    const abort = new AbortController();
    let busy = false;
    let pending = false;
    const queueRefresh = () => { void refresh(true); };
    async function refresh(retryWhenBusy = false) {
      if (abort.signal.aborted || document.hidden || paging.current || historic.current) return;
      if (busy) { pending ||= retryWhenBusy; return; }
      busy = true;
      const version = historyVersion.current;
      const opening = initialPage.current;
      try {
        const result = await history({ open: opening && !targetId, target: opening && !files ? targetId : undefined }, abort.signal);
        if (abort.signal.aborted || version !== historyVersion.current) return;
        setLoaded(true);
        if (result.error) {
          setHistoryError(opening && targetId ? "Сообщение недоступно." : "Не удалось загрузить историю. Повторяем подключение…");
          return;
        }
        setHistoryError("");
        const thread = result.data as Thread;
        const ordered = thread.messages.toReversed();
        lastRead.current = Math.max(lastRead.current, thread.last_read);
        setReaders(thread.readers);
        if (opening) {
          initialPage.current = false;
          if(!files&&hadMarker)void hub(client,"resume",{chat:chat.id,id:resume}).then(()=>onChanged()).catch(()=>{});
          if(resume&&!files)setUnreadBoundary(resume);
          setHasOlder(thread.has_older);
          setMoreRecent(thread.has_newer);
          if (!files && targetId) setFocusMessage({ id: targetId });
          else if (!files && thread.first_unread) {
            setUnreadBoundary(current => current ?? thread.first_unread);
            setFocusMessage({ id: thread.first_unread, initial: true });
          }
        } else if (!files && !scrolledToEnd.current) {
          if (thread.first_unread) setUnreadBoundary(current => current ?? thread.first_unread);
          if (latestShown.current !== null && ordered.length && ordered[0].id > latestShown.current) {
            setMoreRecent(true);
            return;
          }
        }
        if (ordered.length) latestShown.current = Math.max(latestShown.current ?? 0, ordered.at(-1)!.id);
        setMessages(previous => {
          if (!ordered.length || !thread.has_older || !previous.length || previous.at(-1)!.id < ordered[0].id) return ordered;
          // A personal removal may also come from another device. Replace the refreshed range.
          return [...previous.filter(m => m.id < ordered[0].id), ...ordered];
        });
      } finally {
        busy = false;
        if (pending) { pending = false; queueRefresh(); }
      }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); markLatest(); }, 12000);
    window.addEventListener(messengerChanged, queueRefresh);
    window.addEventListener("focus", queueRefresh);
    document.addEventListener("visibilitychange", queueRefresh);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      window.removeEventListener(messengerChanged, queueRefresh);
      window.removeEventListener("focus", queueRefresh);
      document.removeEventListener("visibilitychange", queueRefresh);
    };
  }, [files, history, markLatest, setMoreRecent, targetId,hadMarker,client,chat.id,resume,onChanged]);

  function dropMessage(id: number) {
    historyVersion.current++;
    setMessages(previous => previous.filter(m => m.id !== id).map(m =>
      m.quote?.id === id ? { ...m, quote: null } : m));
    select(previous => previous.filter(value => value !== id));
    if (quote?.id === id) changeDraft({ body, quote: null });
    if (targetId === id) openChat(chat.id);
  }

  const newest = messages.at(-1)?.id;
  useEffect(()=>{
    if(!newest||files||document.hidden)return;
    void hub(client,"received",{chat:chat.id,id:newest}).catch(()=>{});
  },[chat.id,client,newest,files]);
  useLayoutEffect(() => {
    const viewport = list.current;
    if (!viewport || files) return;
    if (focusMessage) {
      const row = viewport.querySelector<HTMLElement>('[data-message="' + focusMessage.id + '"]');
      if (row) {
        viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 65;
        const bottom = !historic.current && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 48;
        setPosition(bottom);
        if (!focusMessage.initial) {
          row.focus({ preventScroll: true });
          setFocusedId(focusMessage.id);
        }
      }
      setFocusMessage(null);
    } else if (scrolledToEnd.current && !historic.current) {
      viewport.scrollTop = viewport.scrollHeight;
    }
    markLatest();
  }, [newest, files, outgoing?.request, body, file, focusMessage, atEnd, markLatest, setPosition]);

  useEffect(() => {
    const viewport = list.current;
    const thread = threadContent.current;
    if (files || !viewport || !thread) return;
    const observer = new ResizeObserver(() => {
      if (scrolledToEnd.current && !historic.current) viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(viewport);
    observer.observe(thread);
    return () => observer.disconnect();
  }, [files]);

  useEffect(() => {
    if (focusedId === null) return;
    const timer = window.setTimeout(() => setFocusedId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [focusedId]);

  function selectPanel(showFiles: boolean) {
    if (files === showFiles || paging.current) return;
    historyVersion.current++;
    initialPage.current = true;
    latestShown.current = null;
    select([]);
    setMessages([]);
    setLoaded(false);
    setHasOlder(false);
    setMoreRecent(false);
    setPosition(true);
    setFiles(showFiles);
  }

  async function navigateHistory(direction: "older" | "newer" | "latest" | "quote", target?: number) {
    if (paging.current) return;
    paging.current = true;
    historyVersion.current++;
    setLoadingOlder(true);
    setActionError("");
    const viewport = list.current;
    const previousHeight = viewport?.scrollHeight ?? 0;
    const previousTop = viewport?.scrollTop ?? 0;
    try {
      const replacing = direction === "latest" || direction === "quote";
      const result = await history({
        before: direction === "older" ? messages[0]?.id : undefined,
        after: direction === "newer" ? messages.at(-1)?.id : undefined,
        target,
      });
      if (result.error) {
        setActionError(direction === "quote" ? "Не удалось открыть цитируемое сообщение." : "Не удалось загрузить историю.");
        return;
      }
      const thread = result.data as Thread;
      const ordered = thread.messages.toReversed();
      setReaders(thread.readers);
      lastRead.current = Math.max(lastRead.current, thread.last_read);
      if (replacing || direction === "older") setHasOlder(thread.has_older);
      if (direction !== "older") setMoreRecent(thread.has_newer);
      if (replacing || direction === "newer") latestShown.current = ordered.at(-1)?.id ?? latestShown.current;
      if (direction === "latest") setPosition(true);
      else if (direction !== "older") setPosition(false);
      if (target) setFocusMessage({ id: target });
      setMessages(current => replacing ? ordered : mergeMessages(current, ordered));
      if (direction === "older" && viewport) {
        requestAnimationFrame(() => { viewport.scrollTop = previousTop + viewport.scrollHeight - previousHeight; });
      }
    } finally {
      paging.current = false;
      setLoadingOlder(false);
    }
  }

  function jumpTo(id: number) {
    if (messages.some(message => message.id === id)) setFocusMessage({ id });
    else void navigateHistory("quote", id);
  }

  async function react(message: Message, emoji: string) {
    if (reactingTo !== null) return;
    setReactingTo(message.id);
    const enabled = !message.reactions?.some(item => item.emoji === emoji && item.mine);
    try {
      const result = await client.rpc("workspace_chat_set_reaction", {
        p_chat: chat.id, p_message: message.id, p_emoji: emoji, p_enabled: enabled,
      });
      if (result.error) { setActionError("Не удалось сохранить реакцию."); return; }
      if(enabled)rememberReaction(userId,emoji);
      setMessages(current => current.map(item => {
        if (item.id !== message.id) return item;
        const reactions = item.reactions ?? [];
        const existing = reactions.find(value => value.emoji === emoji);
        if ((existing?.mine ?? false) === enabled) return item;
        const count = (existing?.count ?? 0) + (enabled ? 1 : -1);
        const others = reactions.filter(value => value.emoji !== emoji);
        return { ...item, reactions: count > 0 ? [...others, { emoji, count, mine: enabled }] : others };
      }));
      onChanged();
    } finally {
      setReactingTo(null);
    }
  }

  function attachMany(values:File[],asDocument:boolean){
    if(!values.length||sending)return;
    if(values.length>10||values.some(f=>f.size>attachmentLimit||f.name.length>255||(!asDocument&&attachmentKind(f.name)!=="photo"))){
      setActionError("До 10 файлов по 200 МБ. Для документов используйте «Как файл».");return;
    }
    setActionError("");onFileChange(values.map(file=>({file,asDocument})));
    requestAnimationFrame(()=>textarea.current?.focus());
  }

  function attach(value: File, asDocument = false) {
    if (sending) return;
    if (value.size > attachmentLimit || value.name.length > 255) {
      setActionError("Размер файла должен быть до 200 МБ, имя — до 255 символов.");
      return;
    }
    setActionError("");
    changeFile({ file: value, asDocument });
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function detectDropZone(event: DragEvent) {
    const bounds = timeline.current?.getBoundingClientRect();
    return bounds && event.clientY >= bounds.top + bounds.height / 2 ? "photo" : "document";
  }

  function dragFiles(event: DragEvent) {
    if (files || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = sending ? "none" : "copy";
    if (!sending) setDropZone(detectDropZone(event));
  }

  function dropFiles(event: DragEvent) {
    if (files || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDropZone(null);
    if (sending) return;
    const picked = event.dataTransfer.files;
    attachMany(Array.from(picked),detectDropZone(event)==="document");
  }

  async function deliver(message: Outgoing) {
    setSending(true);
    setActionError("");
    setProgress(message.attachment ? 0 : null);
    try {
      if (message.attachment && alreadyUploaded.current !== message.request) {
        const path = chat.id + "/" + userId + "/" + message.request;
        await uploadAttachment(client, path, message.attachment.file, setProgress);
        alreadyUploaded.current = message.request;
      }
      const result = message.album ? await client.rpc("workspace_messenger_hub",{p_op:"send",p_args:{
        chat:chat.id,request:message.request,value:message.body,filename:message.attachment?.file.name,album:message.album,reply:message.quote?.id
      }}) : await client.rpc("workspace_chat_send_everyday", {
        p_chat: chat.id, p_request: message.request, p_body: message.body,
        p_file_name: message.attachment?.file.name ?? null, p_sticker: message.sticker, p_reply: message.quote?.id ?? null,
      });
      if (result.error || !result.data) throw result.error;
      const accepted = {
        ...(result.data as Message),
        quote: message.quote,
        file_size: message.attachment?.file.size ?? null,
      };
      if (historic.current) void navigateHistory("latest");
      else setMessages(previous => previous.some(item => item.id === accepted.id)
        ? previous : mergeMessages(previous, [accepted]));
      alreadyUploaded.current = null;
      const [next,...rest]=message.rest??[];
      if(next){const tail={...next,rest};setOutgoing(tail);await deliver(tail);return}
      setOutgoing(null);
      onChanged();
    } catch (error) {
      const reason = typeof error === "object" && error && "message" in error ? String(error.message) : "";
      setActionError(/too large|maximum.*size|exceeded.*size|413/i.test(reason)
        ? "Хранилище отклонило файл по размеру. Проверьте серверный лимит."
        : "Не удалось отправить сообщение. Попробуйте ещё раз.");
    } finally {
      setSending(false);
      setProgress(null);
    }
  }

  function send(sticker: StickerId | null = null) {
    if (readOnly || outgoing || (!sticker && !body.trim() && !file)) return;
    const attachment = sticker ? null : file;
    const album=attachment&&moreFiles.length?crypto.randomUUID():undefined;
    const message:Outgoing = {
      album,rest:album?moreFiles.map(item=>({album,request:createMessageRequestId(item.asDocument),attachment:item,body:"",sticker:null,quote:null})):undefined,
      request: createMessageRequestId(attachment?.asDocument === true), sticker,
      body: sticker ? "" : body.trim(), attachment, quote,
    };
    if (!historic.current) setPosition(true);
    setOutgoing(message);
    setExpressions(false);
    changeDraft({ body: sticker ? body : "", quote: null });
    if (!sticker) changeFile(null);
    void deliver(message);
  }

  function wrap(mark:string){
    const field=textarea.current;if(!field)return;
    const a=field.selectionStart,b=field.selectionEnd;
    if(body.length+mark.length*2>4000)return;
    changeDraft({quote,body:body.slice(0,a)+mark+body.slice(a,b)+mark+body.slice(b)});
    requestAnimationFrame(()=>{field.focus();field.setSelectionRange(a+mark.length,b+mark.length)});
  }

  function insertEmoji(emoji: string) {
    const field = textarea.current;
    const start = field?.selectionStart ?? body.length;
    const end = field?.selectionEnd ?? start;
    if (body.length - (end - start) + emoji.length > 4000) return;
    changeDraft({ body: body.slice(0, start) + emoji + body.slice(end), quote });
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(start + emoji.length, start + emoji.length); });
  }

  async function download(message: Message) {
    if (!message.file_path || !message.file_name || downloading !== null) return;
    setDownloading(message.id);
    setActionError("");
    try {
      const result = await client.storage.from(bucket).createSignedUrl(message.file_path, 120);
      if (result.error) throw result.error;
      const url = new URL(result.data.signedUrl);
      url.searchParams.set("download", message.file_name);
      const link = document.createElement("a");
      link.href = url.href;
      link.download = message.file_name;
      link.click();
    } catch {
      setActionError("Не удалось скачать файл.");
    } finally {
      setDownloading(null);
    }
  }

  const outgoingPhoto = outgoing?.attachment && !outgoing.attachment.asDocument &&
    attachmentKind(outgoing.attachment.file.name) === "photo";
  const outgoingEmoji = outgoing && !outgoing.sticker && !outgoing.attachment ? largeMessageEmoji(outgoing.body) : null;

  return (
    <div className={styles.splitChat} data-wide={wideTopic} data-topic={!!activeTopic}>
    <section className={styles.conversation} data-custom-file-drop={files ? undefined : ""}
      onDragEnter={dragFiles} onDragOver={dragFiles} onDrop={dropFiles}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropZone(null);
      }}
      onDragEnd={() => setDropZone(null)} data-details={false} aria-label={chat.title}>
      {taskMessage && <MessageTask source={{ chat: chat.id, message: taskMessage.id,
        order: orderNumber(taskMessage.body) ?? orderNumber(chat.title) }} onClose={() => setTaskMessage(null)} />}
      {recording&&<Recorder close={()=>record(false)} pulse={()=>pulse(true)} attach={f=>attach(f,true)} />}
      {schedule&&<Schedule client={client} chat={chat.id} body={body} close={()=>plan(false)} done={()=>changeDraft({body:"",quote:null})}/>}
      {detailsOpen&&<ChatProfile client={client} chat={chat} chats={chats} user={userId} close={()=>setDetailsOpen(false)}
        open={(id,mid,topic)=>{setDetailsOpen(false);if(topic)showTopic(topic);else if(id!==chat.id)openChat(id);else if(mid){if(files){selectPanel(false);openChat(id,mid)}else jumpTo(mid)}else selectPanel(false)}}
        options={onOptions} files={()=>{setDetailsOpen(false);selectPanel(true)}}/>}
      {browseTopics&&<Modal title="Обсуждения" close={()=>browse(false)}>
        <TopicList client={client} chat={chat.id} open={showTopic}/>
      </Modal>}
      {creatingTopic&&<TopicMembers client={client} chat={chat.id} people={people} source={creatingTopic} user={userId}
        open={showTopic} close={()=>createTopic(undefined)}/>}
      {topicId&&!activeTopic&&!loadingTopics&&<button className={styles.pinnedStrip} onClick={()=>openChat(chat.id)}>
        {topicError||"Обсуждение недоступно"} · Закрыть
      </button>}
      {menu&&<MessageOptions user={userId} point={point} quick={prefs.quick} chooseQuick={onQuick} react={emoji=>void react(menu,emoji)} currentReactions={menu.reactions??[]}
        select={()=>{toggleSelected(menu.id);setMenu(null)}} hide={()=>dropMessage(menu.id)} readOnly={readOnly}
        download={()=>void download(menu)}  client={client} chats={chats} chat={chat} message={menu} own={menu.sender_id===userId}
        close={()=>setMenu(null)} changed={patch=>setMessages(prev=>prev.map(m=>m.id===menu.id?{...m,...patch,...(patch.removed?{file_name:null,file_path:null,sticker:null,quote:null,reactions:[],saved:false,pinned:false}: {})}:m))}
        task={()=>{setTaskMessage(menu);setMenu(null)}} thread={()=>{createTopic(menu);setMenu(null)}} reply={()=>{changeDraft({body,quote:quoteFor(menu)});setMenu(null);textarea.current?.focus()}}/>}
      {discussion==="search"?<SearchPanel client={client} chat={chat.id} people={people} chats={chats} close={()=>setDiscussion(null)} open={(_,id)=>jumpTo(id)}/>:
        discussion&&<ThreadPanel client={client} chat={chat.id} id={discussion.id} close={()=>{setDiscussion(null);onChanged()}}
          jump={id=>{setDiscussion(null);jumpTo(id)}} reply={m=>{setDiscussion(null);changeDraft({body,quote:{id:m.id,name:m.sender_name,text:(m.body||m.file_name||"Стикер").slice(0,180)}});requestAnimationFrame(()=>textarea.current?.focus())}}/>}
      <header className={styles.chatHeader}>
        <button type="button" className={styles.back} onClick={onBack} aria-label="К списку чатов"><Icon name="back" /></button>
        <button type="button" className={styles.identity} aria-label="Сведения о чате" title="Открыть профиль и вложения" onClick={()=>setDetailsOpen(true)}>
        <Avatar name={chat.title} path={chat.avatar_path} client={client} symbol={chat.group_avatar} />
        <span className={styles.chatTitle}>
          <strong title={chat.title}>{chat.title}</strong>
          <span data-active={!!typing||(!chat.is_group&&peers[0]?.online)}>{typing?(chat.is_group?typing.name+" ":"")+(typing.recording?"записывает голосовое…":"печатает…"):chat.is_group?[kinds[chat.kind],chat.order_ref,chat.member_count+" участников",people.filter(p=>p.online).length+" в сети"].filter(Boolean).join(" · "):status(peers[0])}</span>
        </span></button>
        <div className={`${styles.filters} ${styles.chatActions}`} aria-label="Разделы чата">
          {chat.is_group&&<button type="button" className={styles.topicButton} aria-label={"Обсуждения"+(fresh?" · "+fresh:"")} title="Обсуждения" onClick={()=>browse(true)}>
            <ChatIcon name="threads"/><span>Обсуждения</span>{!!fresh&&<b>{fresh}</b>}
          </button>}
          {!files && <button type="button" className={styles.iconButton} aria-label="Поиск сообщений" title="Поиск сообщений в чате"
            disabled={loadingOlder} onClick={() => setDiscussion("search")}><Icon name="search" /></button>}
          {files&&<button type="button" aria-pressed={!files} onClick={() => selectPanel(false)} disabled={loadingOlder || sending}>Чат</button>}
          <button type="button" className={styles.iconButton} aria-label="Действия с чатом" title="Действия с чатом" onClick={e=>onOptions(below(e.currentTarget))}><ChatIcon name="more"/></button>
        </div>
      </header>
      {!!selection.length&&<div className={styles.selectedBar}><strong>Выбрано · {selection.length}</strong>
        <button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(messages.filter(m=>selection.includes(m.id)).map(m=>m.body||m.file_name||"Стикер").join("\n"));select([])}catch{setActionError("Не удалось скопировать сообщения")}}}>Скопировать</button>
        <button type="button" onClick={()=>select([])}>Отмена</button></div>}
      {!files&&chat.pin&&<button className={styles.pinnedStrip} onClick={()=>jumpTo(chat.pin!.id)}>Закреплено · {chat.pin.text}</button>}
      <div className={styles.chatBody} data-wallpaper={!files}>
        {!files && <ChatWallpaper wallpaper={wallpaper} />}
        <div className={styles.timeline} ref={timeline}>
          {dropZone && <div className={styles.dropOverlay} aria-hidden="true">
            <div data-current={dropZone === "document"}><Icon name="file" /><strong>Как файл</strong><span>Скачать оригинал отдельным файлом</span></div>
            <div data-current={dropZone === "photo"}><Icon name="photo" /><strong>Как фото</strong><span>Показать изображение прямо в переписке</span></div>
          </div>}
        <div className={styles.history} ref={list} onScroll={event => {
          const element = event.currentTarget;
          const bottom = !historic.current && element.scrollHeight - element.scrollTop - element.clientHeight < 48;
          if (files) return;
          if(element.scrollTop<60&&hasOlder&&!loadingOlder&&element.scrollHeight>element.clientHeight)void navigateHistory("older");
          if (bottom !== scrolledToEnd.current) setPosition(bottom);
          if (bottom) markLatest();
        }}>
          <div className={styles.thread} ref={threadContent}>
            {hasOlder && <button className={styles.older} onClick={() => void navigateHistory("older")} disabled={loadingOlder}>{loadingOlder ? "Загрузка…" : files ? "Предыдущие файлы" : "Предыдущие сообщения"}</button>}
            {historyError && <p className={styles.notice} role="status">{historyError}</p>}
            {!historyError && !messages.length && <p className={styles.notice}>{!loaded ? "Загрузка…" : files ? "В этом чате пока нет файлов." : "Начните переписку."}</p>}
            {messages.map((message, index) => {
              const own = message.sender_id === userId;
              const written = new Date(message.created_at);
              const stamp = date.format(written);
              const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);
              const dayLabel = stamp===date.format(new Date())?"Сегодня":stamp===date.format(yesterday)?"Вчера":written.getFullYear() === new Date().getFullYear() ? shortDate.format(written) : stamp;
              const previous = messages[index - 1];
              const next = messages[index + 1];
              const continues = Boolean(!own && chat.is_group && message.sender_id && next?.sender_id === message.sender_id &&
                stamp === date.format(new Date(next.created_at)) && (files || unreadBoundary !== next.id));
              const photo = !files && !!message.file_name && !!message.file_path &&
                chatAttachmentKind(message.file_name, message.file_path, message.file_as_document) === "photo";
              const largeEmoji = !files && !message.sticker && !message.file_path ? largeMessageEmoji(message.body) : null;
              const contents = !files && <>
                {message.quote && <QuoteCard quote={message.quote} onJump={jumpTo} />}
                {message.sticker ? <Sticker id={message.sticker} /> : message.body && <MessageText text={message.body} large={largeEmoji} />}
              </>;
              const status = <footer className={styles.messageStatus}>
                {message.saved&&<span title="В избранном">★</span>}{message.pinned&&<Icon name="pin"/>}{message.decision&&<span>✓ Решение</span>}{message.edited&&!message.removed&&<span>изм.</span>}
                <time dateTime={message.created_at}>{time.format(written)}</time>
                {own && <Delivery delivered={peers.some(p=>p.delivered>=message.id&&p.joined<message.id)} read={readers.filter(reader => reader.last_read >= message.id && reader.joined_after < message.id).length} />}
              </footer>;

              return (
                <div key={message.id} data-message={message.id} data-highlighted={focusedId === message.id}
                  data-continues={continues || undefined} tabIndex={-1}>
                  {(!previous || stamp !== date.format(new Date(previous.created_at))) && <div className={styles.date}><time dateTime={message.created_at}>{dayLabel}</time></div>}
                  {!files && unreadBoundary === message.id && <div className={styles.unreadBoundary}>Новые сообщения</div>}
                  <div className={own ? styles.ownRow : styles.incomingRow} data-picked={selection.includes(message.id)}
                    data-selecting={!!selection.length && !message.removed}
                    onClick={event => {
                      if (selection.length && !message.removed && !(event.target as Element).closest("button,input,a,audio,video")) toggleSelected(message.id);
                    }}>
                    {!!selection.length&&!message.removed&&<input className={styles.messageCheck} type="checkbox" aria-label={"Выбрать сообщение "+message.id} checked={selection.includes(message.id)} onChange={()=>toggleSelected(message.id)}/>}

                    {!own && chat.is_group && <span className={styles.avatarSlot} title={continues ? undefined : message.sender_name}>
                      {!continues && <Avatar name={message.sender_name} path={message.avatar_path} client={client} />}
                    </span>}
                    <article onContextMenu={e=>{if(!selection.length&&!message.removed&&!window.getSelection()?.toString()){e.preventDefault();showMenu(message,{x:e.clientX,y:e.clientY})}}} onDoubleClick={e=>{if(!selection.length&&prefs.quick&&!message.removed&&!(e.target as Element).closest("button,a,video,audio,input")){window.getSelection()?.removeAllRanges();void react(message,prefs.quick)}}}
                      data-album={!!message.album&&message.album===previous?.album} data-removed={!!message.removed} className={own ? styles.ownMessage : styles.message}
                      aria-label={!own && chat.is_group ? "Сообщение от " + message.sender_name : undefined}
                      data-emoji-only={!files && (largeEmoji || message.sticker) ? "" : undefined}
                      data-photo={photo ? "" : undefined}>
                      {!own&&chat.is_group&&!photo&&(!previous||previous.sender_id!==message.sender_id||stamp!==date.format(new Date(previous.created_at)))&&<strong className={styles.author}>{message.sender_name.trim()}</strong>}
                      {photo ? (message.quote || message.body) && <div className={styles.photoCaption}>{contents}</div> : contents}
                      {message.file_name && message.file_path && /^voice-.*\.(webm|ogg|m4a)$/i.test(message.file_name)?<Voice client={client} chat={chat.id} path={message.file_path} id={message.id} listened={message.listened} download={()=>void download(message)}/>:message.file_name && message.file_path && <ChatAttachment key={message.file_path} fileName={message.file_name}
                        path={message.file_path} client={client} inline={!files} asDocument={message.file_as_document} icon={<Icon name="file" />}
                        fileSize={message.file_size} photoMeta={photo ? status : undefined}
                        downloading={downloading === message.id} disabled={downloading !== null} onDownload={() => void download(message)} />}
                      {!files&&chat.is_group&&!message.removed&&!selection.length&&
                        <TopicEntry client={client} people={people} items={topics.filter(t=>t.source===message.id)} open={showTopic} create={()=>createTopic(message)}/>}
                      {!files&&!!message.replies&&<button className={styles.branch} onClick={()=>setDiscussion(message)}>{message.resolved?"Закрыто":"Ответы в чате"} · {message.replies}{!!message.unread_replies&&" · новых "+message.unread_replies} →</button>}
                      {!files && !selection.length && !message.removed && <MessageActions onMore={position=>showMenu(message,position)} reactions={message.reactions??[]} disabled={reactingTo!==null}
                        onReply={readOnly?undefined:()=>{changeDraft({body,quote:quoteFor(message)});textarea.current?.focus()}}
                        onReaction={emoji=>void react(message,emoji)}/>}
                      {!photo && status}
                    </article>
                  </div>
                </div>
              );
            })}
            {!files && outgoing && !messages.some(message => message.request_id === outgoing.request) && (
              <article className={styles.ownMessage} data-pending data-emoji-only={outgoingEmoji || outgoing.sticker ? "" : undefined}
                data-photo={outgoingPhoto ? "" : undefined}>
                {outgoing.quote && <QuoteCard quote={outgoing.quote} onJump={jumpTo} />}
                {outgoing.sticker ? <Sticker id={outgoing.sticker} /> : outgoing.body && <MessageText text={outgoing.body} large={outgoingEmoji} />}
                {outgoing.attachment && <LocalAttachment file={outgoing.attachment.file} asDocument={outgoing.attachment.asDocument} icon={<Icon name="file" />} />}
                <footer className={styles.messageStatus}>
                  {sending ? <span role="status">{progress === null ? "Отправляем…" : progress < 100 ? "Загрузка " + progress + "%" : "Отправляем…"}</span> : <>
                    <span>Не отправлено</span>
                    <button type="button" onClick={() => void deliver(outgoing)}>Повторить</button>
                    <button type="button" onClick={() => { setOutgoing(null); setActionError(""); }}>Убрать</button>
                  </>}
                </footer>
              </article>
            )}
            {hasNewer && <button type="button" className={styles.older} disabled={loadingOlder}
              onClick={() => void navigateHistory("newer")}>Более новые сообщения</button>}
          </div>
        </div>
        {!files && (!atEnd || hasNewer) && <button type="button" className={styles.jumpLatest}
          disabled={loadingOlder} onClick={() => void navigateHistory("latest")}>↓ К последним</button>}
        </div>
        {actionError && <p className={styles.error} role="alert">{actionError}</p>}
        {!files&&readOnly&&<p className={styles.notice}>Публиковать могут владелец и модераторы канала.</p>}
        {!files && !readOnly && <form className={styles.composer} onSubmit={event => { event.preventDefault(); send(); }}>
          {expressions && <Expressions onEmoji={insertEmoji} onSticker={send} close={() => setExpressions(false)} canSend={!outgoing} />}
          {quote && <div className={styles.draftQuote}>
            <ChatIcon name="reply" />
            <QuoteCard quote={quote} onJump={jumpTo} />
            <CloseButton className={styles.removeQuote} aria-label="Убрать цитату"
              onClick={() => { changeDraft({ body, quote: null }); textarea.current?.focus(); }} />
          </div>}
          {file && <LocalAttachment file={file.file} asDocument={file.asDocument} icon={<Icon name="file" />} compact onRemove={() => onFileChange(moreFiles)} />}
          {file&&attachmentKind(file.file.name)==="photo"&&moreFiles.every(f=>attachmentKind(f.file.name)==="photo")&&<div className={styles.tools}>
            <button type="button" onClick={()=>onFileChange((savedFile??[]).map(f=>({...f,asDocument:!file.asDocument})))}>{file.asDocument?"Показать как фото":"Отправить как файл"}</button>
          </div>}
          {moreFiles.length>0&&<div className={styles.tools}>{moreFiles.map((f,i)=><button type="button" key={i} onClick={()=>onFileChange((savedFile??[]).filter((_,n)=>i+1!==n))}>{f.file.name} ×</button>)}</div>}
          {formatting&&<div className={styles.formatBar}>
            <button type="button" aria-label="Жирный" title="Жирный" onClick={()=>wrap("**")}><b>B</b></button>
            <button type="button" aria-label="Курсив" title="Курсив" onClick={()=>wrap("_")}><i>I</i></button>
            <button type="button" aria-label="Зачёркнутый" title="Зачёркнутый" onClick={()=>wrap("~~")}><s>S</s></button>
            <button type="button" disabled={!body.trim()||!!quote||!!file} title="Для текстовых сообщений без цитаты" onClick={()=>plan(true)}>Отложить</button></div>}
          {mention&&suggestions.length>0&&<div className={styles.suggestions} role="listbox" id="mention-suggestions" aria-label="Участники чата">
           {suggestions.map((person,index)=><button type="button" role="option" aria-selected={index===highlight} key={person.id} id={"participant-"+index}
             onMouseDown={event=>event.preventDefault()} onClick={()=>pickMention(person.name)}>
             <Avatar name={person.name} client={client} path={person.avatar}/>{person.name}</button>)}
          </div>}
          <div className={styles.composerRow}>
            <input type="file" multiple ref={input} hidden disabled={sending} onChange={event => {
              const value=Array.from(event.target.files??[]);
              event.target.value = "";
              attachMany(value,true);
            }} />
            <button type="button" className={styles.iconButton} aria-label="Прикрепить файл" onClick={() => input.current?.click()} disabled={sending}><Icon name="attach" /></button>
            <button type="button" className={styles.iconButton} aria-label="Форматирование и отправка позже" aria-expanded={formatting} onClick={()=>showFormat(!formatting)}>Аа</button>
            <div className={styles.editor} data-text={body}><textarea ref={textarea} aria-label="Сообщение" placeholder={activeTopic?"Сообщение группе":"Сообщение"} enterKeyHint="send" rows={1} maxLength={4000} value={body}
              aria-autocomplete="list" aria-controls={suggestions.length?"mention-suggestions":undefined} aria-activedescendant={suggestions.length?"participant-"+highlight:undefined}
              onChange={event => {changeDraft({ body: event.target.value, quote });updateMention(event.target);pulse()}}
              onClick={e=>updateMention(e.currentTarget)}
              onKeyUp={e=>{if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key))updateMention(e.currentTarget)}}
              onBlur={e=>{if(!(e.relatedTarget instanceof Element&&e.relatedTarget.closest("#mention-suggestions")))matchMention(null)}}
              onPaste={event => {
                const image = clipboardPhoto(event.clipboardData);
                if (!image) return;
                event.preventDefault();
                if (file) { setActionError("Уберите текущее вложение, чтобы вставить фото."); return; }
                attach(image);
              }}
              onKeyDown={event => {
                if(suggestions.length&&!event.nativeEvent.isComposing){
                  if(event.key==="ArrowUp"||event.key==="ArrowDown"){event.preventDefault();focusMention(i=>(i+suggestions.length+(event.key==="ArrowUp"?-1:1))%suggestions.length);return}
                  if(event.key==="Escape"){event.preventDefault();event.stopPropagation();matchMention(null);return}
                  if(event.key==="Enter"||event.key==="Tab"){event.preventDefault();pickMention((suggestions[highlight]??suggestions[0]).name);return}
                }
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (!event.repeat) send();
                }
              }} /></div>
            <button type="button" className={styles.iconButton} aria-label="Эмодзи и стикеры" aria-expanded={expressions} onClick={() => {matchMention(null);setExpressions(open => !open)}}><Icon name="expressions" /></button>
            {body.trim()||file?<button type="button" className={styles.sendButton} aria-label="Отправить" disabled={!!outgoing} onClick={()=>send()}><svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 3l19 9-19 9 2-8 11-1-11-1z"/></svg></button>:<button type="button" className={styles.iconButton} title="Голосовое сообщение" aria-label="Записать голосовое" onClick={()=>record(true)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/></svg></button>}
          </div>
        </form>}
      </div>
    </section>
    {activeTopic&&<DiscussionPane key={activeTopic.id} topic={activeTopic} user={userId} chat={chat.id} people={people} client={client}
      wide={wideTopic} expand={()=>widen(!wideTopic)} close={()=>{widen(false);openChat(chat.id)}}
      jump={()=>{widen(false);openChat(chat.id);if(files){selectPanel(false);openChat(chat.id,activeTopic.source)}else jumpTo(activeTopic.source)}}/>}
    </div>
  );
}

export default function Messenger() {
  const [client, setClient] = useState<Client | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const onChanged = useCallback(() => window.dispatchEvent(new Event(messengerChanged)), []);
  const selected = useSearchParams().get("chat");
  const linkedMessage=useSearchParams().get("message");
  const [panel,setPanel]=useState<string|null>(null);
  const [options,optionsFor]=useState<{id:string;point:Point}|null>(null);
  const [resetChat,reset]=useState(0);
  const [category,choose]=useState("");
  const [profileId,profile]=useState<string|null>(null);
  const [today,tick]=useState(()=>new Date());
  useEffect(()=>{
    let timer:number;
    function update(){
      const date=new Date();
      tick(date);
      clearTimeout(timer);
      timer=window.setTimeout(update,new Date(date.getFullYear(),date.getMonth(),date.getDate()+1).getTime()-date.getTime()+25)
    }
    timer=window.setTimeout(update,0);
    document.addEventListener("visibilitychange",update);
    return ()=>{clearTimeout(timer);document.removeEventListener("visibilitychange",update)}
  },[]);
  const [compact,collapse]=useState(false);
  const [expanded,expand]=useState(false);
  const [prefs,P]=useState(defaults);
  const [online,connected]=useState(true);
  const user=snapshot?.user_id;
  const key="panda-hub:"+user;
  function persist(p:Preferences){P(p);try{localStorage.setItem(key,JSON.stringify(p))}catch{}}
  useEffect(()=>{if(!user||!client)return;
    function sync(){try{
      const stored=JSON.parse(localStorage.getItem(key)||"{}");
      P({quick:stored.quick===""||allReactions.some(([v])=>v===stored.quick)?stored.quick:defaults.quick,
        width:typeof stored.width==="number"?Math.min(480,Math.max(336,stored.width)):defaults.width})
    }catch{P(defaults)}}
    function beat(){if(!document.hidden&&navigator.onLine&&client)void hub(client,"pulse").catch(()=>{})}
    function connection(){connected(navigator.onLine);if(navigator.onLine){beat();onChanged()}}
    const frame=requestAnimationFrame(()=>{sync();connected(navigator.onLine)});
    beat(); const timer=setInterval(beat,20000);
    window.addEventListener("online",connection);window.addEventListener("offline",connection);
    window.addEventListener("storage",sync);document.addEventListener("visibilitychange",beat);
    return ()=>{cancelAnimationFrame(frame);clearInterval(timer);window.removeEventListener("online",connection);window.removeEventListener("offline",connection);window.removeEventListener("storage",sync);document.removeEventListener("visibilitychange",beat)}
  },[key,user,client,onChanged]);
  useEffect(()=>{function esc(e:KeyboardEvent){if(e.key==="Escape"&&!document.querySelector("dialog[open]"))expand(false)}window.addEventListener("keydown",esc);return ()=>window.removeEventListener("keydown",esc)},[]);

  function setSelected(chat: string | null, message?:number, topic?:string) {
    profile(null);
    const url = new URL(window.location.href);
    if(topic)url.searchParams.set("topic",topic);else url.searchParams.delete("topic");
    if(message)url.searchParams.set("message",String(message));else url.searchParams.delete("message");
    if (chat) url.searchParams.set("chat", chat);
    else url.searchParams.delete("chat");
    window.history.replaceState(null, "", url);
  }
  const [search, setSearch] = useState("");
  const [orders, setOrders] = useState(false);
  const [unread, setUnread] = useState(false);
  const [creating, setCreating] = useState(false);
  const [pinning, setPinning] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [fileDrafts, setFileDrafts] = useState<Record<string, DraftAttachment[] | undefined>>({});
  const [error, setError] = useState("");
  const refresh = useRef<() => void>(() => {});

  useEffect(() => {
    const abort = new AbortController();
    let supabase: Client | undefined;
    let busy = false;
    let pending = false;
    const onEvent = () => { void load(true); };
    async function load(retryWhenBusy = false) {
      if (abort.signal.aborted || document.hidden) return;
      if (busy) { pending ||= retryWhenBusy; return; }
      busy = true;
      const result = await Promise.resolve().then(() => {
        supabase ??= createClient();
        return supabase.rpc("workspace_messenger_hub",{p_op:"index"}).abortSignal(abort.signal);
      }).catch(() => null);
      if (abort.signal.aborted) return;
      busy = false;
      if (!result || result.error) setError("Мессенджер недоступен. Повторяем подключение…");
      else {
        setClient(supabase ?? null);
        setError("");
        setSnapshot(result.data as Snapshot);
      }
      if (pending) { pending = false; onEvent(); }
    }
    refresh.current = () => void load();
    void load();
    const timer = window.setInterval(refresh.current, 18000);
    document.addEventListener("visibilitychange", onEvent);
    window.addEventListener(messengerChanged, onEvent);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onEvent);
      window.removeEventListener(messengerChanged, onEvent);
    };
  }, []);

  async function togglePin(chat: Chat) {
    if (!client || pinning) return;
    setPinning(chat.id);
    const result = await client.rpc("workspace_chat_set_pin", { p_chat: chat.id, p_pinned: !chat.pinned_at });
    if (result.error) setError("Не удалось изменить закрепление.");
    else onChanged();
    setPinning(null);
  }

  const activeChat = snapshot?.chats.find(chat => chat.id === selected);
  const conversationKey = snapshot && activeChat ? snapshot.user_id + ":" + activeChat.id : "";
  const profileChat=snapshot?.chats.find(c=>c.id===profileId);
  function filter(value:string){
    choose(value==="unread"||value==="orders"?"":value);
    setUnread(value==="unread");setOrders(value==="orders");setPanel(null)
  }
  const unseenCount=snapshot?.chats.filter(c=>!c.archived&&(c.unread||c.manual||c.topic_unread)).length??0;
  const activeFilter=unread?"unread":orders?"orders":category;
  const optionChat=snapshot?.chats.find(c=>c.id===options?.id);
  const folders=Array.from(new Set(snapshot?.chats.flatMap(c=>c.folder?[c.folder]:[])||[])).sort();
  const chats = snapshot?.chats.filter(chat => (category==="archive"?chat.archived:!chat.archived)&&
    (!category||category==="archive"||(category==="personal"?!chat.is_group:category==="groups"?chat.is_group:category==="mentions"?chat.mention:category==="pinned"?chat.pinned_at:category==="muted"?chat.muted:category.startsWith("folder:")?chat.folder===category.slice(7):chat.kind===category))&&
    (!orders || chat.kind==="order"||!!orderNumber(chat.title)) && (!unread || chat.unread > 0||chat.manual||chat.topic_unread) && (chat.title+" "+(chat.order_ref||"")).toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <main className={`${styles.messenger} ${styles.messageColors}`} data-open={Boolean(activeChat)} aria-label="Мессенджер" data-collapsed={compact} data-expanded={expanded} style={{"--rail-width":prefs.width+"px"} as CSSProperties}>
      {profileChat&&profileChat.id!==selected&&client&&snapshot&&<ChatProfile chat={profileChat} chats={snapshot.chats} user={snapshot.user_id} client={client}
        close={()=>profile(null)} options={point=>optionsFor({id:profileChat.id,point})} open={setSelected}/>}
      {panel==="filters"&&<Modal title="Фильтры чатов" close={()=>setPanel(null)}>
        <div className={styles.folderList}>
        {[["personal","Личные"],["groups","Все группы"],["orders","По заказам"],["project","Проекты"],["department","Отделы"],["mentions","Упоминания"],["pinned","Закреплённые"],["muted","Без звука"],["archive","Архив"],
        ...folders.map(f=>["folder:"+f,f])].map(([key,label])=><button key={key} type="button" aria-pressed={activeFilter===key} onClick={()=>filter(key)}><ChatIcon name={key==="archive"?"archive":"folder"}/>{label}</button>)}
        </div>
        <button onClick={()=>expand(!expanded)}><ChatIcon name="expand"/>{expanded?"Вернуть размер":"Развернуть мессенджер"}</button>
      </Modal>}
      {client&&snapshot&&panel===""&&<SearchPanel client={client} chats={snapshot.chats} open={setSelected} initial="" query={search} close={()=>setPanel(null)}/>}
      {optionChat&&client&&snapshot&&options&&<ChatOptions client={client} chats={snapshot.chats} chat={optionChat} point={options.point}
        close={()=>optionsFor(null)} open={setSelected} done={gone=>{
          optionsFor(null);profile(null);
          if(selected===optionChat.id){setSelected(gone?null:selected);reset(n=>n+1)}
        }}/>}
      {(!online||error)&&<div role="status" className={styles.network}>{online?error:"Нет связи. Черновик остаётся на устройстве."}</div>}
      <aside className={styles.sidebar} aria-label="Чаты">
        <button className={styles.resize} aria-label="Ширина списка чатов" title="Перетащите или используйте стрелки" onKeyDown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();persist({...prefs,width:Math.min(480,Math.max(336,prefs.width+(e.key==="ArrowLeft"?-16:16)))})}}}
        onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)){const x=e.clientX-e.currentTarget.parentElement!.getBoundingClientRect().left;P({...prefs,width:Math.min(480,Math.max(336,x))})}}}
        onPointerUp={()=>persist(prefs)} onDoubleClick={()=>persist({...prefs,width:defaults.width})}/>
        <button type="button" className={styles.unfold} aria-label="Развернуть список чатов" onClick={()=>collapse(false)}>»</button>
        <nav className={styles.chatRail} aria-label="Разделы чатов">
          {([["","Все","chat"],["unread","Новые","unread"]] as const).map(([id,label,icon])=>
           <button type="button" key={id} title={label}
             aria-pressed={activeFilter===id}
             onClick={()=>{filter(id);setSearch("")}}>
             <ChatIcon name={icon}/><span>{label}</span>
             {id==="unread"&&!!unseenCount&&<em>{unseenCount}</em>}
           </button>)}
          <button type="button" className={styles.fold} title="Свернуть до аватаров" aria-label="Свернуть список чатов" onClick={()=>collapse(true)}><ChatIcon name="collapse"/></button>
          <button type="button" aria-label={expanded?"Вернуть размер":"Развернуть мессенджер"} title={expanded?"Вернуть размер":"Развернуть мессенджер"} onClick={()=>expand(!expanded)}><ChatIcon name="expand"/></button>
        </nav>
        <div className={styles.inbox}>
        <header className={styles.inboxHeader}>
          <div className={styles.inboxTitle}>
            <h1>Чаты</h1>
            <div className={styles.inboxActions}>
              <button type="button" className={styles.newChat} onClick={() => setCreating(true)} disabled={!snapshot || !!error} title="Новый чат" aria-label="Новый чат"><Icon name="add" /></button>
            </div>
          </div>
          <div className={styles.search}>
            <Icon name="search" />
            <input aria-label="Поиск чатов" placeholder="Найти" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={e=>{if(e.key==="Enter")setPanel("")}} />
            {(!!folders.length || snapshot?.chats.some(chat => chat.archived)) &&
              <button type="button" title="Фильтры чатов" aria-label="Фильтры чатов" onClick={()=>setPanel("filters")}><ChatIcon name="filters"/></button>}
            <button type="button" title="Поиск по всем сообщениям" aria-label="Поиск по всем сообщениям" onClick={()=>setPanel("")}><ChatIcon name="threads"/></button>
          </div>
          {activeFilter&&!["channel","unread"].includes(activeFilter)&&<button className={styles.filterTag} onClick={()=>filter("")}>{category.startsWith("folder:")?category.slice(7):({orders:"По заказам",personal:"Личные",groups:"Группы",mentions:"Упоминания",pinned:"Закреплённые",muted:"Без звука",archive:"Архив"} as Record<string,string>)[activeFilter]||kinds[activeFilter]} ×</button>}
        </header>
        <div className={styles.chats}>
          {error && <p className={styles.notice} role="status">{error}</p>}
          {!error && !snapshot && <p className={styles.notice}>Загружаем чаты…</p>}
          {!error && chats?.length === 0 && <div className={styles.notice} role="status">
            {category?"В этой папке пока нет подходящих чатов.":orders ? "Нет чатов с номером заказа в названии." : unread ? "Нет подходящих непрочитанных чатов." :
              search ? "В названиях чатов совпадений нет." : "Нажмите «+», чтобы начать чат."}
            {(category||orders || unread || search) && <button type="button" className={styles.moreHistory}
              onClick={() => { choose("");setSearch(""); setOrders(false); setUnread(false); }}>Сбросить поиск и фильтры</button>}
          </div>}
          {chats?.map(chat => (
            <div className={styles.chatRow} key={chat.id} data-online={!!chat.online} onContextMenu={e=>{e.preventDefault();optionsFor({id:chat.id,point:{x:e.clientX,y:e.clientY}})}} data-pinned={!!chat.pinned_at}>
            <button type="button" className={styles.chatAvatar} aria-label={"Открыть профиль · "+chat.title} onClick={e=>e.currentTarget.parentElement!.clientWidth<100?setSelected(chat.id):profile(chat.id)}>
              <Avatar name={chat.title} path={chat.avatar_path} client={client??undefined} symbol={chat.group_avatar}/>
            </button>
            <button type="button" className={styles.chat} title={chat.title} aria-label={chat.title+(chat.unread?" · "+chat.unread+" непрочитанных":"")} aria-current={selected === chat.id ? "true" : undefined} onClick={() => setSelected(chat.id)}>
              <span className={styles.avatarSpacer} aria-hidden="true"/>
              <span className={styles.chatPreview}>
                <strong>{chat.mention?"@ ":""}{chat.title}{chat.muted?" · тихо":""}</strong>
                <span className={styles.chatPreviewLine}>
                  {chat.is_group && chat.preview_sender && <span className={styles.previewSender} title={chat.preview_sender}>
                    {chat.preview_sender}:
                  </span>}
                  {chat.preview_sticker && <Sticker id={chat.preview_sticker} thumbnail decorative />}
                  <span className={styles.previewText}><EmojiText text={
                    drafts[(user??"")+":"+chat.id]?.body?"Черновик · "+drafts[(user??"")+":"+chat.id].body:chat.preview_sticker ? "Стикер" : chat.preview || "Нет сообщений"
                  } /></span>
                </span>
              </span>
              <span className={styles.chatStatus}>
                {chat.last_at && <time dateTime={chat.last_at}>{chatTimestamp(chat.last_at,today)}</time>}
                {(chat.manual||chat.topic_unread)&&!chat.unread&&<span className={styles.unread} title={chat.topic_unread?"Новое в обсуждениях":"Непрочитанное"}>{chat.topic_unread?<ChatIcon name="threads"/>:"•"}</span>}
                {chat.unread > 0 && <span className={styles.unread} aria-label={"Непрочитанных · " + chat.unread}>{chat.unread > 99 ? "99+" : chat.unread}</span>}
              </span>
            </button>
            <button className={styles.chatMore} aria-label={"Настроить чат "+chat.title} onClick={e=>optionsFor({id:chat.id,point:below(e.currentTarget)})}>•••</button>
            <button type="button" className={styles.pinChat} disabled={pinning === chat.id} aria-pressed={!!chat.pinned_at}
              title={chat.pinned_at ? "Открепить чат" : "Закрепить чат"}
              aria-label={(chat.pinned_at ? "Открепить чат " : "Закрепить чат ") + chat.title}
              onClick={() => void togglePin(chat)}><Icon name="pin" /></button>
            </div>
          ))}
        </div>
        </div>
      </aside>
      {activeChat && client && snapshot
        ? <Conversation detailsOpen={profileId===activeChat.id} setDetailsOpen={v=>profile(v?activeChat.id:null)} openChat={setSelected} onQuick={quick=>persist({...prefs,quick})} key={conversationKey+":"+linkedMessage+":"+resetChat} chats={snapshot.chats} prefs={prefs} onOptions={point=>optionsFor({id:activeChat.id,point})} savedDraft={drafts[conversationKey]} savedFile={fileDrafts[conversationKey]}
            onDraftChange={draft => setDrafts(current => ({ ...current, [conversationKey]: draft }))}
            onFileChange={file => setFileDrafts(current => ({ ...current, [conversationKey]: file.length?file:undefined }))}
            chat={activeChat} client={client} userId={snapshot.user_id} onBack={() => setSelected(null)} onChanged={onChanged} />
        : <div className={styles.empty}><Icon name="chat" /><p>{snapshot && selected ? "Чат или сообщение недоступны." : "Выберите чат или начните новый"}</p></div>}
      {creating && client && snapshot && <NewChat client={client} userId={snapshot.user_id} chats={snapshot.chats} onClose={() => setCreating(false)} onCreated={id => {
        setSelected(id);
        choose("");setSearch("");
        setOrders(false);
        setUnread(false);
        setCreating(false);
        onChanged();
      }} />}
    </main>
  );
}
