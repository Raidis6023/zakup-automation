import {
  advertisingWindowKey, advertisingBillingScope, confirmedAdvertisingScope,
  normalizeFlatStats, preflightAdvertisingScope, splitAdvertisingPending,
  ledgerRetryTime, advertisingReconciliation, billedSkuDays, dailyAdvertisingBillingEvidence
} from "./advertising-recovery.mjs";
import {restoreAdvertisingRetry, v8CampaignRetryDelay, nextAdvertisingRetry} from "./advertising-retry.mjs";

const dayMs = 86400000;
const date = (d,n) => new Date(Date.parse(d)+n*dayMs).toISOString().slice(0,10);
const iso = n => new Date(n).toISOString();
const idOk = n => Number.isSafeInteger(n) && n>0;

// Only single-day checkpoints can leave the rolling window. Never revive
// an old overlapping multi-day cursor or turn a corrupt cursor into a zero.
export function historyDates(windows,covered,through) {
  return windows.filter(w=>w.from===w.to && w.key===advertisingWindowKey(w.from,w.to) &&
    /^\d{4}-\d\d-\d\d$/.test(w.from) && Number.isFinite(Date.parse(w.from)) &&
    date(w.from,0)===w.from && w.from<=through && !covered.has(w.from));
}

export function readHistory(rows) {
  const entries=[];
  for(const row of rows){
    try{
    const p=JSON.parse(row.last_message);
    if(p.from!==p.to || row.sync_key!==advertisingWindowKey(p.from,p.to) ||
       !row.updated_at || row.stage!=="partial")continue;
    entries.push({key:row.sync_key,updatedAt:row.updated_at,progress:p});
    }catch{ /* Leave the bad cursor untouched; other dates can still recover. */ }
  }
  return entries;
}

// Ledger exceptions come first, even if fullstats is cooling down. Rotate
// by last single-day visit, not by the last write of a shared report.
export function nextHistoryDay(entries,now) {
  const rank=p=>{
    if(!p.ledger && ledgerRetryTime(p)<=now && !(Date.parse(p.listing_retry_at)>now))
      return ["OUTSIDE_WINDOW","DAY_MISMATCH"].includes(p.ledger_check?.reason)?0:1;
    if(p.ledger && p.next===p.ids?.length && p.deferred?.length===0)return 2;
    return 3;
  };
  const visited=e=>Date.parse(e.progress.history_checked_at || e.progress.ledger_check?.at || e.updatedAt)||0;
  return entries.filter(({progress:p})=>!(Date.parse(p.listing_retry_at)>now) &&
    !(p.limit_status===429 && Date.parse(p.retryAt)>now) &&
    (rank(p)<2 || !(Date.parse(p.retryAt)>now) ||
      (p.ledger && p.deferred?.length && p.retry_after_by_campaign && !p.quota_wait &&
       !(Date.parse(p.window_retry_at)>now) && !(p.ledger_retry>now) &&
       (!(Date.parse(p.lifecycle_checked_at)>now-6*3600000)||
        (Array.isArray(p.deferred)&&p.deferred.length<=50&&p.deferred.some(id=>!p.priority_ids?.includes(id)&&(needsPeriod(p,id,now)||sparseDue(p,id,now))))))))
    .sort((a,b)=>rank(a.progress)-rank(b.progress)||visited(a)-visited(b))[0]?.progress.from;
}

function queue(p,now,metadata) {
  if(p.missing_reason==="SKU_RECONCILIATION" || !p.ledger?.charges || !Array.isArray(p.ids) || !p.ids.length || !p.ids.every(idOk) ||
    !Number.isInteger(p.next) || p.next<0 || p.next>p.ids.length ||
    !Array.isArray(p.deferred) || !Array.isArray(p.excluded) || !p.stats ||
    Date.parse(p.listing_retry_at)>now || Date.parse(p.retryAt)>now && p.limit_status===429)return;
  const due=restoreAdvertisingRetry(p,p.deferred,now);
  if(due.windowRetryAt)return;
  const all=[...new Set([...p.deferred,...p.ids.slice(p.next)])];
  const priority=new Set(p.priority_ids ?? all.slice(0,p.priority_scope?.priority_pending??all.length));
  for(const id of Object.keys(p.ledger.charges))priority.add(Number(id));
  const fresh=now-Date.parse(p.ledger_at);
  const evidence=preflightAdvertisingScope(p.ids,p.next,p.deferred,p.excluded,p.stats,metadata,
    fresh>=0 && fresh<=3600000 ? p.ledger : null,p.from,p.to);
  const excluded=new Set(evidence.excluded);
  const pending=all.filter(id=>!excluded.has(id));
  return {priority,pending,excluded:[...excluded],due:due.byCampaign};
}

// A retry limited to gap days excludes activity needed to reconcile the
// campaign total. Query the entire reporting interval, but only commit
// the outstanding dates. The per-ID delay belongs to the failed daily
// request. Both paths share the durable provider and window cooldowns.
function needsPeriod(p,id,now){
  if(!p.lifecycle_checked_at||p.quota_wait||p.ledger_retry>now||p.ledger?.charges?.[id]||
    p.ledger_hints?.includes(id)||Object.hasOwn(p.stats??{},id)||(p.attempts?.[id]??0)<3)return false;
  const last=p.period_probes?.[id];
  const interval=last?.solo&&last.version==="v4"?24*3600000:
    ["omitted","empty","http"].includes(last?.reason)?60000:6*3600000;
  return !last||now-Date.parse(last.at)>=interval;
}

// Sparse v4 exports have no explicit zero rows. Cross-check a day against
// a wider export with two known, paid controls. A blank/partial response
// alone is never evidence. Retain the distinction from a reported zero.
function sparseDue(p,id,now){
  const last=p.period_probes?.[id];
  return p.lifecycle_checked_at && !p.quota_wait && !(p.ledger_retry>now) &&
    !p.ledger?.charges?.[id] && !p.ledger_hints?.includes(id) && !Object.hasOwn(p.stats??{},id) &&
    (p.attempts?.[id]??0)>=3 && last?.solo && last.http===200 &&
    ["empty","unbalanced"].includes(last.reason) &&
    !(Date.parse(last.checkAt)>now-3600000);
}

export function pairedPlan(entries,eligible,metadata,now){
  for(const entry of entries){
    const p=entry.progress;
    if(p.next!==p.ids?.length||!p.deferred?.length||p.from!==p.to||
      dailyAdvertisingBillingEvidence(p,p.from,now)?.state!=="billing_verified"||
      p.ledger_check?.rejected!==0||p.ledger_check.at!==p.ledger_at||
      p.ledger_check.accepted!==p.ledger.events||
      !["OK","MATCHED_DAY","MATCHED_BOUNDARY"].includes(p.ledger_check.reason))continue;
    const q=queue(p,now,metadata);
    if(!q||q.pending.some(id=>q.priority.has(id)))continue;
    const controls=p.ids.filter(id=>eligible.has(id)&&!q.excluded.includes(id)&&
      p.ledger.charges[id]?.amount>0&&p.stats[id]>0).sort((a,b)=>p.stats[b]-p.stats[a]).slice(0,2);
    if(controls.length!==2)continue;
    const selected=q.pending.filter(id=>eligible.has(id)&&sparseDue(p,id,now)).slice(0,48);
    if(!selected.length)continue;
    const day=p.from;
    const end=[date(day,27),date(iso(now+3*3600000).slice(0,10),-1)].sort()[0];
    if(end<day)continue;
    return {version:"v4",paired:true,ids:[controls[0],...selected,controls[1]],controls,
      day,from:date(end,-27),to:end,targets:[{entry,q,selected}]};
  }
}

// Require two independent positive controls, validated SKU rows, a clean
// billing statement and no contradicting saved activity (even free orders).
export function pairedEvidence(plan,period,daily,stored){
  const result=new Set();
  if(!period?.rows?.length||!daily?.rows?.length)return result;
  const {entry,selected}=plan.targets[0],day=plan.day;
  const index=(raw,from,to)=>new Map(normalizeFlatStats(raw,plan.ids,from,to).map(c=>[c.advertId,c]));
  let wide,one;
  try{wide=index(period,plan.from,plan.to);one=index(daily,day,day);}catch{return result;}
  for(const id of plan.controls){
    const a=dayMetrics(wide.get(id),day,true,true),b=dayMetrics(one.get(id),day,true,true);
    const saved=stored.filter(r=>r.snapshot_day===day&&Number(r.campaign_id)===id);
    if(!a||!b||!saved.length||!sameMoney(a.spend,entry.progress.stats[id])||
       ![a,b].every(report=>report.rows.length===saved.length&&saved.every(s=>{
         const r=report.rows.find(row=>row.nm_id===Number(s.nm_id));
         return r&&s.spend!=null&&sameMoney(r.spend,Number(s.spend))&&
           ["views","clicks"].every(k=>s[k]!=null&&r[k]===Number(s[k]));
       })))return result;
  }
  for(const id of selected){
    const prev=entry.progress.period_probes[id];
    if(one.has(id)||wide.get(id)?.days.some(d=>d.date===day))continue;
    const known=stored.filter(r=>Number(r.campaign_id)===id);
    const campaign=wide.get(id);
    if(known.some(s=>{
      if(s.snapshot_day===day)return true;
      const r=dayMetrics(campaign,s.snapshot_day,true,false)?.rows.find(row=>row.nm_id===Number(s.nm_id));
      return !r||s.spend==null||!sameMoney(r.spend,Number(s.spend))||
        ["views","clicks","orders"].some(k=>s[k]!=null&&r[k]!==Number(s[k]));
    }))continue;
    // A prior sparse campaign with activity needs positive confirmation
    // of its other dates; don't discard contradictory provider evidence.
    if(prev.days>0&&(!campaign||prev.from===plan.from&&prev.to===plan.to&&campaign.days.length<prev.days))continue;
    if(prev.activity?.some(d=>d.day>=plan.from&&d.day<=plan.to&&
      !sameMoney(dayMetrics(campaign,d.day,true,false)?.spend,d.spend)))continue;
    result.add(id);
  }
  return result;
}

export function periodPlan(entries,eligible,metadata,now){
  const targets=[],counts=new Map(),solo=new Set(),flat=new Set();
  for(const entry of entries){
    const p=entry.progress;
    if(!p.lifecycle_checked_at||p.next!==p.ids?.length||!p.deferred?.length||p.deferred.length>50)continue;
    const q=queue(p,now,metadata);
    if(!q)continue;
    const selected=q.pending.filter(id=>eligible.has(id)&&!q.priority.has(id)&&needsPeriod(p,id,now));
    if(!selected.length)continue;
    for(const id of selected){
      counts.set(id,(counts.get(id)??0)+1);
      const previous=p.period_probes?.[id];
      if(["omitted","empty","invalid","unbalanced","http"].includes(previous?.reason))solo.add(id);
      if(previous?.solo&&previous.version==="v3")flat.add(id);
    }
    targets.push({entry,q,selected});
  }
  if(!targets.length)return;
  const order=[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)||a-b);
  const firstSolo=order.find(id=>solo.has(id));
  const bulk=order.filter(id=>!solo.has(id));
  const ids=bulk.length?bulk.slice(0,50):[firstSolo];
  const dates=entries.map(e=>e.progress.from).sort();
  const yesterday=date(iso(now+3*3600000).slice(0,10),-1);
  const to=[date(dates[0],27),yesterday].sort()[0];
  const from=date(to,-27);
  if(from>dates[0]||to<dates.at(-1))return;
  const version=ids.length===1&&flat.has(ids[0])?"v4":"v3";
  return {version,period:true,ids,from,to,targets:targets.map(t=>({...t,
    selected:t.selected.filter(id=>ids.includes(id))})).filter(t=>t.selected.length)};
}

export function planHistory(entries,eligible,metadata,now) {
  const work=[],candidates=new Map();
  for(const entry of entries){
    const p=entry.progress, q=queue(p,now,metadata);
    if(!q)continue;
    const ready=[];
    for(const id of q.pending){
      if(!eligible.has(id)||q.due[id]>now)continue;
      const attempts=p.attempts?.[id]??0;
      const billed=!!p.ledger.charges[id]?.events;
      const priority=billed?0:q.priority.has(id)?1:2;
      const version=p.versions?.[id]==="v4"?"v3":"v4";
      const candidate={id,priority,attempts,version};
      ready.push(candidate);
      const prev=candidates.get(id);
      if(!prev || priority<prev.priority || priority===prev.priority && attempts<prev.attempts)
        candidates.set(id,candidate);
    }
    work.push({entry,q,ready});
  }
  const sorted=[...candidates.values()].sort((a,b)=>a.priority-b.priority || a.attempts-b.attempts || a.id-b.id);
  if(!sorted.length)return null;
  const version=sorted[0].version;
  // After both formats missed a priority campaign, isolate the exact
  // campaign/day. A broad report can omit this date or fail as a whole.
  // Only one target consumes the attempt; leave other days untouched.
  const lead=sorted[0];
  if(lead.priority<2 && lead.attempts>=2){
    const target=work.find(w=>w.ready.includes(lead));
    const day=target.entry.progress.from;
    return {version,ids:[lead.id],targets:[{...target,selected:[lead.id]}],from:day,to:day};
  }
  // Periodically retry long-running background gaps at day granularity.
  // A sparse multi-day response need not include an explicit zero day.
  // Keep bulk batches between probes and charge retries only to the day read.
  if(lead.priority===2 && lead.attempts%8>=6){
    const target=work.find(w=>w.ready.includes(lead));
    const day=target.entry.progress.from;
    const ids=target.ready.filter(c=>c.version===version && c.priority===2)
      .sort((a,b)=>a.attempts-b.attempts||a.id-b.id).slice(0,50).map(c=>c.id);
    return {version,ids,targets:[{...target,selected:ids}],from:day,to:day};
  }
  const ids=sorted.filter(c=>c.version===version).slice(0,50).map(c=>c.id);
  const targets=[];
  for(const {entry,q,ready} of work){
    const selected=ready.filter(c=>c.version===version && ids.includes(c.id)).map(c=>c.id);
    if(selected.length)targets.push({entry,q,selected});
  }
  const dates=targets.map(t=>t.entry.progress.from).sort();
  const from=dates[0],to=dates.at(-1);
  if(!from||dates.length>28||date(from,27)<to)throw Error("Invalid WB history window");
  return {version,ids,targets,from,to};
}

// v3 returns per-app items. Reject partial dimensions, duplicate entries,
// invalid totals and campaigns not explicitly reported for the given day.
const amount=n=>Number.isFinite(n)&&n>=0;
const counter=n=>amount(n)&&Number.isSafeInteger(n);
const sameMoney=(x,y)=>Math.abs(Math.round(x*100)-Math.round(y*100))<=1;
export function dayMetrics(campaign,day,flat,billed){
  if(!campaign || !Array.isArray(campaign.days) || !amount(campaign.sum))return null;
  if(!flat && (campaign.days.some(d=>!amount(d?.sum)) ||
    !sameMoney(campaign.sum,campaign.days.reduce((n,d)=>n+d.sum,0))))return null;
  if(!campaign.days.length)return !flat&&!billed&&campaign.sum===0&&
    [campaign.views,campaign.clicks,campaign.orders,campaign.atbs,campaign.shks,campaign.sum_price]
      .every(n=>n==null||n===0)?{rows:[],spend:0}:null;
  const found=campaign.days.filter(d=>typeof d?.date==="string"&&d.date.slice(0,10)===day);
  if(found.length!==1 || !Array.isArray(found[0].apps) || !amount(found[0].sum))return null;
  const rows=new Map(),seen=new Set();
  for(const app of found[0].apps){
    if(!Array.isArray(app?.nms))return null;
    let appSpend=0;
    for(const item of app.nms){
      if(!idOk(item?.nmId)||!amount(item.sum)||!amount(item.sum_price)||
        ![item.views,item.clicks,item.orders,item.atbs,item.shks].every(counter))return null;
      const key=String(app.appType)+"/"+item.nmId;
      if(!flat&&seen.has(key))return null;
      seen.add(key);
      const r=rows.get(item.nmId)??{campaign_id:campaign.advertId,nm_id:item.nmId,spend:0,views:0,clicks:0,
        orders:0,sum_price:0,payload:{atbs:0,shks:0,source:flat?"fullstats_v4":"fullstats"}};
      appSpend+=item.sum;
      r.spend+=item.sum;r.views+=item.views;r.clicks+=item.clicks;
      r.orders+=item.orders;r.sum_price+=item.sum_price;
      r.payload.atbs+=item.atbs;r.payload.shks+=item.shks;
      rows.set(item.nmId,r);
    }
    if(!flat && app.sum!=null && (!amount(app.sum)||!sameMoney(app.sum,appSpend)))return null;
  }
  const spend=[...rows.values()].reduce((n,r)=>n+r.spend,0);
  if(!sameMoney(spend,found[0].sum)||billed&&spend<=0||!rows.size&&flat)return null;
  if(!flat)for(const name of ["views","clicks","orders"]){
    if(found[0][name]!=null && found[0][name]!==[...rows.values()].reduce((n,r)=>n+r[name],0))return null;
  }
  return {rows:[...rows.values()],spend};
}

// v3 may omit quiet dates inside an otherwise populated report. Only
// certify a zero residual when every additive measure balances exactly.
function balancesPeriod(c,plan){
  if(!Array.isArray(c?.days)||!c.days.length)return false;
  const seen=new Set();
  for(const d of c.days){
    const day=typeof d?.date==="string"?d.date.slice(0,10):"";
    if(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||date(day,0)!==day||
      day<plan.from||day>plan.to||seen.has(day)||!dayMetrics(c,day,false,false))return false;
    seen.add(day);
  }
  if(c.boosterStats!=null&&(!Array.isArray(c.boosterStats)||
    c.boosterStats.some(b=>!seen.has(String(b?.date).slice(0,10)))))return false;
  return ["views","clicks","orders","atbs","shks","canceled","sum","sum_price"].every(k=>{
    const scale=k==="sum"||k==="sum_price"?100:1;
    const exact=n=>amount(n)&&counter(Math.round(n*scale))&&Math.abs(n*scale-Math.round(n*scale))<1e-7;
    return exact(c[k])&&c.days.every(d=>exact(d[k]))&&
      Math.round(c[k]*scale)===c.days.reduce((sum,d)=>sum+Math.round(d[k]*scale),0);
  });
}

export function historyChanges(plan,raw,now,stored=new Set(),http=null,invalid=false) {
  const flat=plan.version==="v4",byId=new Map();
  let malformed=invalid;
  try{
    let campaigns=raw?.data??raw?.stats??raw?.items??raw;
    if(flat){
      if(!Array.isArray(raw?.rows))throw Error("WB history response");
      const groups=new Map();
      for(const row of raw.rows){
        if(!plan.ids.includes(row?.advertId))throw Error("WB campaign identity");
        if(!groups.has(row.advertId))groups.set(row.advertId,[]);
        groups.get(row.advertId).push(row);
      }
      campaigns=[];
      for(const [id,rows] of groups){
        try{campaigns.push(...normalizeFlatStats({rows},[id],plan.from,plan.to));}
        catch{malformed=true;} // Retry this campaign, retain valid peers.
      }
    }
    if(!Array.isArray(campaigns))throw Error("WB history response");
    for(const c of campaigns){
      if(!plan.ids.includes(c?.advertId)||byId.has(c.advertId))throw Error("WB campaign identity");
      byId.set(c.advertId,c);
    }
  }catch{byId.clear();malformed=invalid||raw!=null;}
  const balanced=new Set();
  if(!flat)for(const [id,c] of byId)if(balancesPeriod(c,plan))balanced.add(id);
  // Never certify an absent day if this very report also omits a known
  // SKU day for the same campaign. A truncated result can balance too.
  const conflicts=new Set();
  if(plan.period&&!flat)for(const key of stored){
    const [day,id]=key.split("/");
    const c=byId.get(Number(id));
    if(c&&(!Array.isArray(c.days)||!c.days.some(d=>String(d?.date).slice(0,10)===day)))conflicts.add(Number(id));
  }
  const changes=[];
  for(const {entry,q,selected} of plan.targets){
    const p=structuredClone(entry.progress),rows=[],pending=new Set(q.pending);
    p.next=p.ids.length;p.excluded=q.excluded;
    p.versions??={};p.attempts??={};p.retry_after_by_campaign={...q.due};
    let confirmed=0;
    for(const id of selected){
      const c=byId.get(id);
      let r=dayMetrics(c,p.from,flat,p.ledger.charges[id]?.amount>0);
      if(plan.period&&c?.days?.length===0&&(!["views","clicks","orders","atbs","shks","canceled","sum","sum_price"].every(k=>c[k]===0)||conflicts.has(id)||c.boosterStats?.length))r=null;
      if(!r&&!conflicts.has(id)&&balanced.has(id)&&!p.ledger.charges[id]&&!p.ledger_hints?.includes(id)&&
        !Object.hasOwn(p.stats,id)&&!stored.has(p.from+"/"+id)&&!c.days.some(d=>d.date.slice(0,10)===p.from)){
        r={rows:[],spend:0};
      }
      if(plan.paired){
        const probe=p.period_probes[id];
        probe.checkAt=iso(now);
        if(!r&&!malformed&&plan.noRows?.has(id)&&sparseDue(entry.progress,id,now)&&
           dailyAdvertisingBillingEvidence(entry.progress,p.from,now)?.state==="billing_verified"){
          // No invented SKU or numeric spend. Persist both scopes for
          // auditing. The publication pass will recheck ledger and facts.
          p.sparse_reports??={};
          p.sparse_reports[id]={range:plan.range,day:p.from,controls:plan.controls,at:iso(now)};
          p.excluded=[...p.excluded,id];
          pending.delete(id);confirmed++;
          delete p.retry_after_by_campaign[id];delete p.versions[id];delete p.attempts[id];
          continue;
        }
      }
      if(plan.period){
        const reason=invalid||malformed?"invalid":http!=null&&http!==200?"http":
          !byId.size?"empty":!c?"omitted":!Array.isArray(c.days)?"invalid":
          r?(c.days.some(d=>String(d?.date).slice(0,10)===p.from)?"reported":"balanced"):
          conflicts.has(id)||stored.has(p.from+"/"+id)?"stored":c.days.some(d=>String(d?.date).slice(0,10)===p.from)?"invalid":"unbalanced";
        p.period_probes??={};
        p.period_probes[id]={at:iso(now),version:plan.version,http,reason,solo:plan.ids.length===1,
          from:plan.from,to:plan.to,days:Array.isArray(c?.days)?c.days.length:null};
        if(reason==="unbalanced"&&plan.ids.length===1&&c.days.length<=31){
          const activity=c.days.map(d=>({day:String(d.date).slice(0,10),spend:d.sum}));
          if(activity.every(d=>/^\d{4}-\d\d-\d\d$/.test(d.day)&&amount(d.spend))&&
            sameMoney(c.sum,activity.reduce((sum,d)=>sum+d.spend,0)))p.period_probes[id].activity=activity;
          else p.period_probes[id].reason="invalid";
        }
      }
      if(!r){
        const n=p.attempts[id]=(p.attempts[id]??0)+1;
        p.versions[id]=plan.version;
        const delay=n>=5&&!q.priority.has(id)?6*3600000:v8CampaignRetryDelay(n,plan.version);
        p.retry_after_by_campaign[id]=now+delay;
        continue;
      }
      rows.push(...r.rows);
      p.stats[id]=r.spend;confirmed++;pending.delete(id);
      delete p.retry_after_by_campaign[id];delete p.versions[id];delete p.attempts[id];
    }
    p.priority_ids=[...q.priority];
    const split=splitAdvertisingPending(p.ids,p.next,[...pending],p.excluded,q.priority);
    p.deferred=[...split.priority,...split.background];
    p.scope=confirmedAdvertisingScope(p.ids,p.deferred,p.excluded,p.next,p.stats);
    p.billing_scope=advertisingBillingScope(p.ledger,p.stats,p.ids,p.deferred,p.excluded,p.next);
    p.priority_scope={...p.priority_scope,priority_pending:split.priority.length,background_pending:split.background.length,
      billed_campaigns:p.billing_scope.charged_campaigns,billed_confirmed:p.billing_scope.charged_confirmed,
      billed_pending:p.billing_scope.charged_pending};
    p.reconciliation=advertisingReconciliation(p.ledger,p.stats,p.ids,p.excluded);
    p.retryAt=nextAdvertisingRetry(p.deferred,p.retry_after_by_campaign,now)??null;
    p.background_next_at=0;p.window_retry_at=null;p.limit_status=null;p.quota_wait=false;
    p.history_batch={from:plan.from,to:plan.to,version:plan.version,at:iso(now),requested:selected.length,
      confirmed,reason:malformed?"invalid":confirmed===selected.length?"ok":byId.size?"partial":"empty"};
    if(confirmed)p.last_progress_at=iso(now);
    p.rows_saved=(p.rows_saved??0)+rows.length;
    changes.push({key:entry.key,updatedAt:entry.updatedAt,progress:p,rows});
  }
  return changes;
}

// The checkpoint and all of its SKU facts are committed by one RPC. A
// stale revision, failed insert or interrupted response cannot skip a page.
export async function runHistoryBatches({db,days,eligible,metadata,interval,deadline,fetchStats,sleep,clock=Date.now}) {
  const keys=days.map(d=>advertisingWindowKey(d,d));
  const read=await db.from("wb_sync_state").select("sync_key,stage,updated_at,last_message")
    .in("sync_key",keys).eq("stage","partial");
  if(read.error)throw read.error;
  const entries=readHistory(read.data??[]);
  const tried=new Set();
  let requests=0,confirmed=0,rows=0;
  let next=0;
  while(clock()<deadline-55000 && requests<6){
    const now=clock();
    const available=new Set([...eligible].filter(id=>!tried.has(id)));
    const ordinary=planHistory(entries,available,metadata,now);
    const billed=ordinary?.targets.some(t=>t.selected.some(id=>t.entry.progress.ledger.charges[id]?.events));
    const pair=!billed&&requests<5&&now+interval<deadline-55000
      ?pairedPlan(entries,available,metadata,now):null;
    const plan=billed?ordinary:pair??periodPlan(entries,available,metadata,now)??ordinary;
    if(!plan)break;
    const guard=await db.from("wb_sync_state").select("next_allowed_at,last_http_status")
      .eq("sync_key","wb_ad_fullstats_rate").maybeSingle();
    if(guard.error)throw guard.error;
    const allowed=Date.parse(guard.data?.next_allowed_at)||0;
    if(allowed>now){
      if(allowed>deadline-55000 || guard.data?.last_http_status===429){
        if(guard.data?.last_http_status===429)return {ok:true,status:"waiting",diagnostic_code:"RATE_LIMIT",
          provider_http_status:429,retryAt:iso(allowed),history_requests:requests};
        next=allowed;break;
      }
      await sleep(allowed-now);
    }
    if(clock()>=deadline-50000)break;
    next=clock()+interval;
    const reserved=await db.from("wb_sync_state").upsert({sync_key:"wb_ad_fullstats_rate",
      next_allowed_at:iso(next),last_http_status:null,updated_at:iso(clock())},{onConflict:"sync_key"});
    if(reserved.error)throw reserved.error;
    let raw=null,http=null,invalid=false;
    try{
      const r=await fetchStats(plan);
      http=r.httpStatus??null;invalid=!!r.invalid;
      if(!r.empty&&!invalid&&(http===null||http===200))raw=r.body;
    }catch(error){
      // Unsupported versions are retried per ID. Account-wide failures
      // must reach the outer durable cooldown handler.
      if(![400,404,422].includes(error.httpStatus))throw error;
      http=error.httpStatus;
    }
    requests++;
    for(const id of plan.ids)tried.add(id);
    const stored=new Set();
    if(plan.version==="v3"&&plan.from!==plan.to&&raw){
      for(let offset=0;;offset+=1000){
        const page=await db.from("wb_finance_ad_daily").select("snapshot_day,campaign_id")
          .gte("snapshot_day",plan.from).lte("snapshot_day",plan.to).in("campaign_id",plan.ids)
          .order("snapshot_day").order("campaign_id").order("nm_id").range(offset,offset+999);
        if(page.error)throw page.error;
        for(const r of page.data??[])stored.add(r.snapshot_day+"/"+r.campaign_id);
        if((page.data?.length??0)<1000)break;
      }
    }
    if(plan.paired){
      // The second export shares the existing account limiter. Never
      // occupy an hour-long slot or shorten a provider cooldown.
      const period=raw;
      const at=Math.max(next,clock());
      if(at>=deadline-55000)break;
      if(at>clock())await sleep(at-clock());
      if(clock()>=deadline-50000)break;
      const check=await db.from("wb_sync_state").select("next_allowed_at,last_http_status")
        .eq("sync_key","wb_ad_fullstats_rate").maybeSingle();
      if(check.error)throw check.error;
      if(Date.parse(check.data?.next_allowed_at)>clock()){next=Date.parse(check.data.next_allowed_at);break;}
      next=clock()+interval;
      const slot=await db.from("wb_sync_state").upsert({sync_key:"wb_ad_fullstats_rate",
        next_allowed_at:iso(next),last_http_status:null,updated_at:iso(clock())},{onConflict:"sync_key"});
      if(slot.error)throw slot.error;
      requests++;
      const dayPlan={...plan,from:plan.day,to:plan.day,ids:[...plan.ids].reverse()};
      let daily;
      try{daily=await fetchStats(dayPlan);}
      catch(error){
        if(![400,404,422].includes(error.httpStatus))throw error;
        daily={httpStatus:error.httpStatus,empty:true};
      }
      const savedRows=[];
      for(let offset=0;;offset+=1000){
        const page=await db.from("wb_finance_ad_daily").select("snapshot_day,campaign_id,nm_id,spend,views,clicks,orders")
          .gte("snapshot_day",plan.from).lte("snapshot_day",plan.to).in("campaign_id",plan.ids)
          .order("snapshot_day").order("campaign_id").order("nm_id").range(offset,offset+999);
        if(page.error)throw page.error;
        savedRows.push(...page.data);
        if(page.data.length<1000)break;
      }
      const valid=!!period&&http===200&&!invalid;
      raw=!daily.empty&&!daily.invalid&&daily.httpStatus===200?daily.body:null;
      plan.noRows=valid&&raw?pairedEvidence(plan,period,raw,savedRows):new Set();
      plan.range=[plan.from,plan.to];
      plan.from=plan.to=plan.day;
      http=daily.httpStatus;invalid=!!daily.invalid;
    }
    const changes=historyChanges(plan,raw,clock(),stored,http,invalid);
    const saved=await db.rpc("wb_save_ad_history",{p_changes:changes});
    if(saved.error)throw saved.error;
    if(!Number.isFinite(Date.parse(saved.data)))throw Error("WB batch commit not confirmed");
    for(const change of changes){
      const entry=entries.find(e=>e.key===change.key);
      entry.progress=change.progress;
      entry.updatedAt=saved.data;
      confirmed+=change.progress.history_batch.confirmed;
      rows+=change.rows.length;
    }
  }
  if(!requests&&!next)return null;
  return {ok:true,status:"partial",history_requests:requests,history_confirmed:confirmed,rows_saved:rows,
    retryAt:iso(Math.max(next,clock()+(confirmed?21000:60000)))};
}

// The history RPC only fills gaps. A confirmed campaign may still have
// older SKU amounts. Reconcile those before waiting for every inactive ID.
export async function nextBillingRepair(db,entries,states,now){
  const candidates=entries.filter(({progress:p})=>{
    if(!p.ledger?.events||!p.ledger.charges||!Array.isArray(p.ids)||!Array.isArray(p.deferred)||
      !p.deferred.length||!Array.isArray(p.excluded)||!p.stats||!Number.isInteger(p.next))return false;
    // Older checkpoints can omit the summary. Trust the cursor and source
    // rows, not a cached count. Already queued paid IDs use the normal path.
    const pending=new Set([...p.deferred,...p.ids.slice(p.next)]);
    if(Object.keys(p.ledger.charges).some(id=>pending.has(Number(id))))return false;
    if(ledgerRetryTime(p)>now||Date.parse(p.listing_retry_at)>now||
      Date.parse(p.billing_review_at)>now-3600000||Date.parse(p.window_retry_at)>now||
      p.limit_status===429&&Date.parse(p.retryAt)>now)return false;
    return true;
  }).sort((a,b)=>(Date.parse(a.progress.billing_review_at)||0)-(Date.parse(b.progress.billing_review_at)||0));
  if(!candidates.length)return;
  const days=candidates.map(e=>e.progress.from),rows=[],issues=new Map();
  for(let offset=0;;offset+=1000){
    const page=await db.from("wb_finance_ad_daily").select("snapshot_day,campaign_id,nm_id,spend")
      .in("snapshot_day",days).order("snapshot_day").order("campaign_id").order("nm_id").range(offset,offset+999);
    if(page.error)throw page.error;
    rows.push(...page.data);
    if(page.data.length<1000)break;
  }
  billedSkuDays(days,states,rows,now,issues);
  for(const {key,progress:p} of candidates){
    const issue=issues.get(p.from);
    if(!issue)continue;
    const ids=issue.ids.filter(id=>!(p.retry_after_by_campaign?.[id]>now));
    if(issue.ids.length&&!ids.length)continue;
    return {key,from:p.from,to:p.from,repair:ids};
  }
}

export async function selectHistoryWindow(db,windows,covered,from,to,now){
  const daily=historyDates(windows,covered,to);
  const old=daily.filter(w=>w.from<from);
  const current=daily.filter(w=>w.from>=from);
  const archive=old.filter(w=>!(Date.parse(w.retryAt)>now))
    .sort((a,b)=>Date.parse(a.updatedAt)-Date.parse(b.updatedAt))[0];
  // Reserve an independent turn for work that has aged out. Old days
  // are never merged with a more recent 28-day window.
  const selectOld=archive && (!current.length||now-Date.parse(archive.updatedAt)>3600000);
  const start=selectOld?archive.from:from;
  const days=(selectOld?old:current).map(w=>w.from).filter(d=>d>=start&&d<=date(start,27));
  if(!days.length)return {days,older:old.length};
  const q=await db.from("wb_sync_state").select("sync_key,stage,updated_at,last_message")
    .in("sync_key",days.map(day=>advertisingWindowKey(day,day))).eq("stage","partial");
  if(q.error)throw q.error;
  const entries=readHistory(q.data??[]);
  const repair=await nextBillingRepair(db,entries,q.data??[],now);
  if(repair)return {days:[],older:old.length,selected:repair};
  const selected=nextHistoryDay(entries,now);
  return {days,older:old.length,selected:selected?{key:advertisingWindowKey(selected,selected),from:selected,to:selected}:undefined};
}

// Publish only verified daily facts. Stats and the financial ledger use
// different posting dates; compare persisted SKU totals to stats, not money
// charged on that date. A positive charge still needs positive SKU spend.
export function unverifiedCampaigns(ids,excluded,ledger,stats,totals){
  const skip=new Set(excluded),bad=new Set();
  for(const id of ids){
    const amount=totals.get(id)??0;
    if(skip.has(id)){
      if(ledger?.charges[id]?.events||totals.has(id))bad.add(id);
      continue;
    }
    if(!Object.hasOwn(stats,id)||!Number.isFinite(stats[id])||stats[id]<0||
      !sameMoney(stats[id],amount)||stats[id]>0&&amount<=0||
      ledger?.charges[id]?.amount>0&&amount<=0)bad.add(id);
  }
  return [...bad];
}
