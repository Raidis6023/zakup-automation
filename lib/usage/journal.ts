import { createHmac, randomBytes } from "node:crypto";
import { readFile, readdir, rename, unlink, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { dayAt, shift, type Snapshot, type UsageEvent } from "./report";
import { matchesReset, type Reset } from "./reset";
import { usageDirectory } from "./directory";
import type { EventRow } from "./protocol";

type Member={user_id:string;system_role:string;admin_level:string|null};
type Event=UsageEvent & {ts:number};
type Job=Snapshot["jobs"][number]&{ts:number};
type Day={access:Snapshot["access"];events:Event[];jobs:Job[]};
type State={salt:string;started:number;enabled:boolean;verified:boolean;checked:string|null;
  resets:Reset[];pending?:Reset;maintained?:string};
const filename="state.json";
const empty=():Day=>({access:[],events:[],jobs:[]});
const id=(state:State,value:string)=>createHmac("sha256",state.salt).update(value).digest("hex");
const jobEvent=(j:Job)=>({...j,feature:"admin.scheduler",action:"job"});
// The standalone web service has one Node process. Route bundles and the
// scheduler share this queue. Replace complete files atomically on the volume.
const runtime=globalThis as typeof globalThis & {pandaUsageQueue?:Promise<void>};
function serial<T>(fn:()=>Promise<T>):Promise<T>{
  const next=(runtime.pandaUsageQueue??Promise.resolve()).then(fn);
  runtime.pandaUsageQueue=next.then(()=>{},()=>{});
  return next;
}
export function journal(dir:string) {
  async function get<T>(name:string,fallback:T):Promise<T>{
    try{return JSON.parse(await readFile(join(dir,name),"utf8"));}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return fallback;throw error;}
  }
  async function put(name:string,data:unknown){
    const path=join(dir,name),tmp=path+".tmp";
    await writeFile(tmp,JSON.stringify(data),{mode:0o600,flush:true});
    await rename(tmp,path);
  }
  const files=async()=>(await readdir(dir)).filter(f=>/^\d{4}-\d\d-\d\d\.json$/.test(f));
  async function erase(state:State,r:Reset){
    let removed=0;
    for(const file of await files()){
      const d=file.slice(0,10);
      if(d<dayAt(r.from)||d>dayAt(r.until))continue;
      const day=await get(file,empty());
      const before=day.events.length+day.jobs.length;
      day.events=day.events.filter(e=>!matchesReset(r,e));
      day.jobs=day.jobs.filter(j=>!matchesReset(r,jobEvent(j)));
      removed+=before-day.events.length-day.jobs.length;
      if(r.scope==="all"&&dayAt(r.from-1)!==d&&dayAt(r.until+1)!==d)day.access=[];
      await put(file,day);
    }
    delete state.pending;
    await put(filename,state);
    return removed;
  }
  async function readState(){
    const state=await get<State|null>(filename,null);
    if(state?.pending)await erase(state,state.pending);
    return state;
  }
  async function maintain(state:State){
    const today=dayAt();
    if(state.maintained===today)return;
    for(const file of await files()){
      const d=file.slice(0,10);
      if(d<shift(today,-390)){await unlink(join(dir,file));continue;}
      if(d>=shift(today,-89)||state.maintained&&d<shift(state.maintained,-89))continue;
      const day=await get(file,empty()), counts=new Map<string,Event>();
      for(const e of day.events){
        const k=[e.actor,e.role,e.mode,e.feature,e.entry,e.market,e.action,e.stage,e.reason].join("|");
        const old=counts.get(k);
        counts.set(k,{...e,ts:Math.max(old?.ts??0,e.ts),operation:null,duration:null,n:(old?.n??0)+e.n});
      }
      day.events=[...counts.values()];
      await put(file,day);
    }
    state.maintained=today;
    state.resets=state.resets.filter(r=>dayAt(r.until)>=shift(today,-90));
    await put(filename,state);
  }
  async function members(state:State,users:Member[]){
    const day=dayAt(),file=day+".json",data=await get(file,empty());
    for(const u of users){
      const actor=id(state,u.user_id),role=u.system_role,admin=["admin","senior_admin"].includes(u.admin_level??"");
      if(role&&!data.access.some(a=>a.actor===actor&&a.role===role&&a.admin===admin))
        data.access.push({day,actor,role,admin});
    }
    await put(file,data);
    state.checked=new Date().toISOString();
    await put(filename,state);
  }
  return {
    status:()=>serial(async()=>{const s=await readState();return s?.enabled??null;}),
    refreshAccess:(fetchMembers:()=>Promise<Member[]>)=>serial(async()=>{
      const s=await readState();
      if(!s)return;
      await maintain(s);
      if(s.enabled&&(!s.checked||dayAt(Date.parse(s.checked))!==dayAt()))await members(s,await fetchMembers());
    }),
    control:(cmd:"start"|"stop"|"verify",users:Member[]=[])=>serial(async()=>{
      const s=await readState();
      if(cmd==="start"){
        if(s?.enabled)return true;
        if(!users.length)return false;
        // Create just our private child on explicit start. A missing parent
        // must not silently turn the journal into transient container data.
        await mkdir(dir,{mode:0o700}).catch(error=>{
          if(error.code!=="EEXIST")throw error;
        });
        const state:State={salt:s?.salt??randomBytes(32).toString("hex"),started:Date.now(),enabled:true,
          verified:false,checked:null,resets:s?.resets??[]};
        await members(state,users);
        await maintain(state);
        return true;
      }
      if(!s?.enabled)return false;
      if(cmd==="verify"){
        if(!s.checked)return false;
        let found=false;
        for(const file of await files()){
          if((await get(file,empty())).events.some(e=>e.ts>=s.started)){found=true;break;}
        }
        if(!found)return false;
      }else if(cmd==="stop")s.enabled=false;
      else return false;
      s.verified=cmd==="verify";
      await put(filename,s);
      return true;
    }),
    record:(user:string,role:string,admin:boolean,rows:EventRow[])=>serial(async()=>{
      const s=await readState();
      if(!s?.enabled)return false;
      await maintain(s);
      const actor=id(s,user);
      const changed=new Map<string,Day>();
      for(const row of rows){
        const ts=Math.min(Date.parse(row.at),Date.now()),day=dayAt(ts);
        if(ts<s.started)continue;
        const operation=id(s,user+":"+row.id+":"+row.op);
        const event:Event={ts,day,actor,role,mode:row.id.startsWith("admin.")||row.action==="admin_page"?"admin":"work",
          feature:row.id,entry:row.entry,market:row.market,action:row.action,stage:row.stage,reason:row.reason??"",
          duration:row.duration??null,operation,flow:null,parent:null,n:1};
        if(s.resets.some(r=>matchesReset(r,event)))continue;
        const data=changed.get(day)??await get(day+".json",empty());
        if(data.events.some(e=>e.operation===operation&&e.stage===row.stage))continue;
        if(!data.access.some(a=>a.actor===actor&&a.role===role&&a.admin===admin))data.access.push({day,actor,role,admin});
        data.events.push(event);
        changed.set(day,data);
      }
      for(const [day,data] of changed)await put(day+".json",data);
      return true;
    }),
    sample:(steps:(Snapshot["jobs"][number]&{at:string})[])=>serial(async()=>{
      const s=await readState();
      if(!s?.enabled)return;
      for(const {at,...step} of steps){
        const ts=Date.parse(at),job={...step,ts};
        if(ts<s.started||ts>Date.now()||dayAt(ts)<shift(dayAt(),-89)||s.resets.some(r=>matchesReset(r,jobEvent(job))))continue;
        const file=dayAt(ts)+".json",data=await get(file,empty());
        const prev=data.jobs.find(j=>j.day===job.day&&j.market===job.market&&j.step===job.step);
        if(prev&&prev.ts>=ts)continue;
        if(prev)Object.assign(prev,job);else data.jobs.push(job);
        await put(file,data);
      }
    }),
    reset:(r:Reset)=>serial(async()=>{
      const s=await readState();
      if(!s)throw Error("No collection");
      s.pending=r;s.resets.push(r);
      // Resume interrupted erasure before the next read or write. Keep the
      // interval to reject delayed retries and stale scheduler snapshots.
      await put(filename,s);
      return erase(s,r);
    }),
    snapshot:(from:string,to:string,users:Member[]=[])=>serial(async():Promise<Snapshot>=>{
      const s=await readState();
      if(s){
        await maintain(s);
        if(s.enabled&&users.length)await members(s,users);
      }
      const out:Snapshot={enabled:!!s?.enabled,verified:!!s?.verified,start:s?dayAt(s.started):null,
        checked:s?.checked??null,last:null,gaps:[],events:[],jobs:[],access:[]};
      if(!s)return out;
      out.resetPeriods=s.resets.map(r=>({from:dayAt(r.from),to:dayAt(r.until)}));
      const jobs=new Map<string,Job>();
      for(const file of (await files()).sort()){
        const d=file.slice(0,10);
        if(d<from||d>shift(to,7))continue;
        const data=await get(file,empty());
        out.access.push(...data.access);
        for(const e of data.events){
          out.events.push(e);
          if(e.ts>=s.started&&(!out.last||e.ts>Date.parse(out.last)))out.last=new Date(e.ts).toISOString();
        }
        for(const j of data.jobs)jobs.set([j.day,j.market,j.step].join("/"),j);
      }
      out.jobs=[...jobs.values()];
      return out;
    }),
  };
}
const directory = usageDirectory();
export const localJournal = directory ? journal(directory) : null;
