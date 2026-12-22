export const stages = new Set(['CANCELLED_BEFORE_PROCESSING','CANCELLED_IN_PROCESSING','CANCELLED_IN_DELIVERY']);
export type Observation = {order_id:string;business_id:string;campaign_id:string;stage:string};
export const genericCancellation = (status:string) => status==='CANCELLED'||status==='CANCELLED_UNKNOWN';

export function cancellationStatus(raw:string, operational:string|undefined, observations:Observation[]){
 const exact=new Set<string>();
 const shops=new Set<string>();
 for(const row of observations){
  exact.add(row.stage);
  shops.add(row.business_id+'/'+row.campaign_id);
 }
 for(const s of [raw,operational])if(s&&stages.has(s))exact.add(s);
 if(exact.size>1||shops.size>1)return 'CANCELLED_UNKNOWN';
 if(exact.size===1)return [...exact][0];
 // A stale PROCESSING/DELIVERY status must never turn a generic cancellation into a charge.
 if(genericCancellation(raw)||genericCancellation(operational??''))return 'CANCELLED_UNKNOWN';
 return operational||raw;
}

export function safeId(value:unknown):value is string{
 return typeof value==='string'&&/^[1-9][0-9]{0,15}$/.test(value)&&Number.isSafeInteger(Number(value));
}

export function groupFbsOrders(orders:unknown[],requested:Set<string>){
 const byId=new Map<string,string>();
 const groups=new Map<string,string[]>();
 for(const row of orders as {orderId:number;fake?:boolean;campaignId:number;programType:string;status:string}[]){
  const id=String(row.orderId),shop=String(row.campaignId);
  if(row.fake||!requested.has(id))continue;
  const match=row.programType==='FBS'&&genericCancellation(row.status)&&safeId(shop)?shop:'';
  byId.set(id,byId.has(id)&&byId.get(id)!==match?'':match);
 }
 for(const [id,shop] of byId)if(shop){
  const ids=groups.get(shop)??[];
  ids.push(id);
  groups.set(shop,ids);
 }
 return groups;
}

export function stageEvidence(rows:unknown[],ids:string[],business:string,shop:string){
 const found=new Map<string,Observation>();
 for(const o of rows as {id:number;status:string;fake?:boolean;campaignId?:number}[]){
  const id=String(o.id);
  if(o.fake||!ids.includes(id)||!stages.has(o.status)||(o.campaignId!=null&&String(o.campaignId)!==shop))continue;
  found.set(id+'/'+o.status,{order_id:id,business_id:business,campaign_id:shop,stage:o.status});
 }
 return [...found.values()];
}
