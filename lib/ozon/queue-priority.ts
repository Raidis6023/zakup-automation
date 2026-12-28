type WindowJob={id:number;date_from:string;date_to:string};
type Pending={job_id:number;day:string;date_to:string;campaign_id:string};
type Bill={day:string;campaign:string|null;valid:boolean;cents:number;type_id:string;items:{expense?:number}[]};

// Only unrequested daily CPC tasks can be combined. The caller owns the account lease.
export function nextBatch(ready:WindowJob[],pending:Pending[],charges:Bill[],yesterday:string,lastDay?:string){
 const amounts=new Map(charges.filter(c=>c.valid&&c.type_id==="41"&&c.cents&&!c.items.length)
   .map(c=>[c.day+"/"+c.campaign,Math.abs(c.cents)]));
 // Rank verifications by the absolute difference. Actual missing charges keep priority.
 for(const c of charges){
   if(!c.valid||c.type_id!=="41"||!c.items.length||!c.cents)continue;
   const gap=Math.abs(c.cents+Math.round(c.items.reduce((s,x)=>s+Number(x.expense??0),0)*100));
   if(gap)amounts.set(c.day+"/"+c.campaign,gap);
 }
 const jobs=new Map(ready.map(j=>[j.id,j]));
 // CPO is a separate one-day report. Never send its numeric Seller ID
 // through the CPC endpoint. Keep the fresh/history rotation below.
 const orders=new Map(charges.filter(c=>c.valid&&c.type_id==="54"&&c.cents)
   .map(c=>[c.day,Math.abs(c.cents)]));
 const cpo=pending.filter(t=>t.campaign_id==="CPO_SELECTED"&&t.day===t.date_to&&
   jobs.get(t.job_id)?.date_from===t.day&&jobs.get(t.job_id)?.date_to===t.day&&orders.has(t.day))
   .map(t=>({job:t.job_id,day:t.day,total:orders.get(t.day)!,ids:["CPO_SELECTED"]}));
 const groups=new Map<number,{job:number;day:string;total:number;ids:string[]}>();
 for(const t of pending){
   const j=jobs.get(t.job_id);
   if(!j||t.day!==j.date_from||t.day!==j.date_to||t.day!==t.date_to||t.campaign_id==="CPO_SELECTED")continue;
   const cost=amounts.get(t.day+"/"+t.campaign_id)??0;
   if(!cost)continue;
   const group=groups.get(j.id)??{job:j.id,day:t.day,total:0,ids:[] as string[]};
   group.total+=cost;
   group.ids.push(t.campaign_id);
   groups.set(j.id,group);
 }
 const ranked=[...cpo,...groups.values()].sort((a,b)=>b.total-a.total||a.day.localeCompare(b.day));
 const fresh=ranked.find(x=>x.day===yesterday);
 const history=ranked.find(x=>x.day<yesterday);
 const pick=lastDay===yesterday?history??fresh:fresh??history;
 if(!pick)return null;
 const cost=(id:string)=>amounts.get(pick.day+"/"+id)??0;
 return {job:pick.job,ids:pick.ids.sort((a,b)=>cost(b)-cost(a)||a.localeCompare(b)).slice(0,10)};
}
