import {getIntegrationSecret} from '../integrations/secrets';
import {savePrograms} from './finance-orders';
import {groupFbsOrders,stageEvidence,safeId} from './cancellation-stage';
type Db=ReturnType<typeof import('../supabase/admin').createAdminClient>;

async function readOrders(key:string,path:string,body:object,stats:boolean,signal:AbortSignal){
 const all:unknown[]=[];
 const seen=new Set<string>();
 let token='';
 do{
  const query=new URLSearchParams({limit:'50'});
  if(token)query.set('pageToken',token);
  const r=await fetch('https://api.partner.market.yandex.ru'+path+'?'+query,{
   method:'POST',headers:{'Api-Key':key,'Content-Type':'application/json'},
   body:JSON.stringify(body),cache:'no-store',redirect:'error',signal,
  });
  if(r.status===403)return null;
  if(!r.ok)throw new Error('Яндекс Маркет · HTTP '+r.status);
  const response=await r.json();
  const page=stats?response.result:response;
  if(response.status==='ERROR'||!Array.isArray(page?.orders))throw Error('Invalid orders response');
  all.push(...page.orders);
  token=page.paging?.nextPageToken??'';
  if(token&&(seen.has(token)||seen.size>=5))throw Error('Invalid pagination');
  seen.add(token);
 }while(token);
 return all;
}

export async function repairBatch(db:Db,from:string,to:string,after:string,signal:AbortSignal,includePrograms=false){
 return reconcile(db,from,to,after,signal,false,includePrograms);
}

async function reconcile(db:Db,from:string,to:string,after:string,signal:AbortSignal,history:boolean,includePrograms=false){
 const pending=await db.rpc(includePrograms?'panda_order_repair_page':'ym_pending_cancellations',{p_from:from,p_to:to,p_after:after});
 if(pending.error)throw pending.error;
 const candidates:{id:string;business:string|null}[]=pending.data;
 let batch=candidates.slice(0,50);
 if(history){
  const missing=await db.rpc('panda_unresolved_orders',{p_from:from,p_to:to});
  if(missing.error)throw missing.error;
  const ids=new Map(batch.map(row=>[row.id,row]));
  for(const row of missing.data??[])if(!ids.has(row.id))ids.set(row.id,row);
  batch=[...ids.values()];
 }
 const denied=new Set<string>();
 const businesses=new Set(batch.map(r=>r.business).filter(safeId));
 let confirmed=0,other=0,schemes=0;
 if(businesses.size){
  const keys=[...new Set((await getIntegrationSecret('yandex_api_key_full')??'').split(/\r?\n/).map(k=>k.trim()).filter(Boolean))];
  if(keys.length!==1)throw Error('Missing key');
  for(const business of businesses){
   const selected=batch.filter(r=>r.business===business&&safeId(r.id)).map(r=>r.id);
   for(let offset=0;offset<selected.length;offset+=50){
    const ids=selected.slice(offset,offset+50);
    if(!ids.length)continue;
    const scope='заказы бизнеса '+business;
    const reply=denied.has(scope)?null:await readOrders(keys[0],'/v1/businesses/'+business+'/orders',{orderIds:ids.map(Number)},false,signal);
    if(!reply)denied.add(scope);
    const orders=reply??[];
    const requested=new Set(ids);
    const programs=await savePrograms(db,{orders},requested);
    schemes+=programs.length;
    other+=programs.filter(row=>row.program!=='FBS').length;
    const groups=groupFbsOrders(orders,requested);
    if(includePrograms||!reply){
     // A closed shop can be missing in the current order API. Use the
     // exact shop from the report only to request the cancellation stage.
     const seen=new Set(orders.map(o=>String((o as {orderId?:unknown}).orderId)));
     const absent=ids.filter(id=>!seen.has(id));
     if(absent.length){
      const facts=await db.rpc('panda_ym_order_facts',{p_from:from,p_to:to});
      if(facts.error)throw facts.error;
      const {cancellationShops}=await import('./report-evidence');
      for(const [shop,extra] of cancellationShops(facts.data,business,new Set(absent))){
       groups.set(shop,[...new Set([...(groups.get(shop)??[]),...extra])]);
      }
     }
    }
    for(const [shop,group] of groups){
     const store='статистика магазина '+shop;
     if(denied.has(store))continue;
     const stats=await readOrders(keys[0],'/v2/campaigns/'+shop+'/stats/orders',{orders:group.map(Number)},true,signal);
     if(!stats){denied.add(store);continue;}
     const rows=stageEvidence(stats,group,business,shop);
     if(!rows.length)continue;
     const saved=await db.from('ym_cancellation_evidence').upsert(rows,{
      onConflict:'order_id,business_id,campaign_id,stage',ignoreDuplicates:true
     });
     if(saved.error)throw saved.error;
     confirmed+=group.filter(id=>rows.filter(r=>r.order_id===id).length===1).length;
    }
   }
  }
 }
 if(denied.size)console.warn('[yandex] HTTP 403',...denied);
 return {denied:[...denied],next:candidates.length>50?batch[49].id:null,checked:batch.length,confirmed,other,schemes};
}

// Keep a verified finance publication available even during a statistics API outage.
export async function repairRecent(db:Db,from:string,to:string,scheduled=false){
 const signal=AbortSignal.timeout(23000);
 let after='';
 for(let i=0;i<6&&!signal.aborted;i++){
  const page=await repairBatch(db,from,to,after,signal);
  if(!page.next){
   if(scheduled&&!signal.aborted){
    const start=new Date(Date.parse(to)-89*86400000).toISOString().slice(0,10);
    await reconcile(db,start,to,'',signal,true);
   }
   return;
  }
  after=page.next;
 }
 console.warn('[yandex] Остались отмены FBS для повторной сверки');
}
