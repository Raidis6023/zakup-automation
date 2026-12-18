import type { DraftAttachment } from "./attachment";
import type { Draft, Mention } from "./composeDraft";
import type { StickerId } from "./appearance";

export type Outgoing = Draft & {
  request:string; album?:string; rest?:Outgoing[]; sticker:StickerId|null;
  attachment:DraftAttachment|null;
  needs?:{name:string;size:number;asDocument:boolean};
};

// A chat switch must not interrupt an upload, discard the rest of an album or
// overwrite the next draft. Never put binary files in localStorage.
const pending=new Map<string,Outgoing>();
const event="panda-outgoing";
export function outstanding(key:string) {
  if(pending.has(key))return pending.get(key)!;
  try {
    const item=JSON.parse(localStorage.getItem(key)??'null') as Outgoing|null;
    if(item?.request && typeof item.body==="string")return item;
  } catch { /* private storage */ }
  return null;
}
export function remember(key:string,item:Outgoing|null) {
  if(item)pending.set(key,item);else pending.delete(key);
  try {
    if(!item)localStorage.removeItem(key);
    else localStorage.setItem(key,JSON.stringify(item,(_,v)=>{
      const a:DraftAttachment|undefined=v?.attachment;
      return a?{...v,attachment:null,needs:{name:a.file.name,size:a.file.size,asDocument:a.asDocument}}:v;
    }));
  }catch{/* The in-memory copy is still available. */}
  window.dispatchEvent(new CustomEvent(event,{detail:key}));
}
export function listenOutbox(key:string,show:(value:Outgoing|null)=>void) {
  const update=()=>show(outstanding(key));
  update();
  window.addEventListener(event,update);
  window.addEventListener("storage",update);
  return ()=>{window.removeEventListener(event,update);window.removeEventListener("storage",update)};
}

export function moveMentions(before:string,after:string,mentions:Mention[]=[]):Mention[]{
  if(before===after)return mentions;
  let left=0,right=0;
  while(left<Math.min(before.length,after.length)&&before[left]===after[left])left++;
  while(right<Math.min(before.length,after.length)-left&&before[before.length-right-1]===after[after.length-right-1])right++;
  return mentions.flatMap(m=>{
    const offset=m.offset+m.name.length+1<=left?m.offset:
      m.offset>=before.length-right?m.offset+after.length-before.length:-1;
    return offset>=0&&after.startsWith("@"+m.name,offset)?[{...m,offset}]:[];
  });
}
export function addresses(body:string,mentions:Mention[]=[]){
  const text=body.trimStart();
  return mentions.map(m=>({...m,offset:m.offset-(body.length-text.length)}))
    .filter(m=>m.offset>=0&&text.startsWith("@"+m.name,m.offset))
    .map(m=>({...m,offset:Array.from(text.slice(0,m.offset)).length}));
}
