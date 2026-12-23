import {safeId} from './cancellation-stage';
import type {Fact} from './report-evidence';
import type {ConfirmedReturn} from './finance';

type ResponsePage={result?:{returns?:{
 id:number|string;orderId:number|string;returnType:string;refundStatus:string;
 items?:{shopSku:string;count:number}[];
}[];paging?:{nextPageToken?:string}}};

// Read-only supplement to the rolling sales feed. Keep only final refunds
// for orders belonging to this report and this shop. No customer fields.
export async function checkReturns(facts:Fact[],api:(path:string)=>Promise<ResponsePage>,previous:Fact[]=[]){
 // The facts query selects the newest snapshot per order. An incomplete
 // later report must not undo a previously confirmed money refund.
 const identity=(f:Fact)=>JSON.stringify([f.business,f.shop,f.id,f.day]);
 const latest=new Map(facts.map(f=>[identity(f),f]));
 for(const old of previous){
  const target=latest.get(identity(old));
  if(!target||!old.refunds?.length)continue;
  target.refunds=[...target.refunds??[],...old.refunds];
 }
 const shops=new Map<string,Map<string,Fact>>();
 for(const f of facts){
  if(!safeId(f.shop)||!safeId(f.id)||!/^возврат(?: |$)/iu.test(f.status.trim()))continue;
  const orders=shops.get(f.shop)??new Map<string,Fact>();
  orders.set(f.id,f);shops.set(f.shop,orders);
 }
 for(const [shop,orders] of shops){
  const ids=[...orders.keys()];
  for(let i=0;i<ids.length;i+=50){
   const batch=ids.slice(i,i+50);
   const tokens=new Set<string>();
   let token='';
   do{
    if(tokens.has(token)||tokens.size>=50)throw Error('ЯМ: неполный список возвратов');
    tokens.add(token);
    const query=new URLSearchParams({orderIds:batch.join(','),limit:'100'});
    if(token)query.set('pageToken',token);
    const {result}=await api('/v2/campaigns/'+shop+'/returns?'+query);
    if(!Array.isArray(result?.returns))throw Error('ЯМ: нет списка возвратов');
    for(const r of result.returns){
     const order=String(r.orderId),id=String(r.id);
     if(!batch.includes(order)||!safeId(id)||r.returnType!=='RETURN'||r.refundStatus!=='REFUNDED')continue;
     const f=orders.get(order)!;
     const totals=new Map<string,number>();
     for(const item of r.items??[]){
      const sku=item.shopSku?.trim();
      if(!sku||!Number.isSafeInteger(item.count)||item.count<=0)continue;
      totals.set(sku,(totals.get(sku)??0)+item.count);
     }
     for(const [sku,units] of totals){
      const rows=latest.get(identity(f))!.refunds??=[];
      const old=rows.find(x=>x.id===id&&x.sku===sku);
      if(old&&old.units!==units)throw Error('ЯМ: противоречие в количестве возврата');
      if(!old)rows.push({id,sku,units});
     }
    }
    token=result.paging?.nextPageToken?.trim()??'';
   }while(token);
  }
 }
}

export function supplementRefunds(saved:ConfirmedReturn[],facts:Fact[],current:(sku:string)=>string){
 const key=(r:ConfirmedReturn)=>JSON.stringify([String(r.order_id),String(r.return_id),r.article]);
 const seen=new Set(saved.map(key));
 for(const f of facts)for(const x of f.refunds??[]){
  const article=current(x.sku);
  if(!article||!safeId(x.id)||!Number.isSafeInteger(x.units)||x.units<=0)continue;
  const row={order_id:f.id,article,return_id:x.id,quantity:x.units};
  if(seen.has(key(row)))continue;
  seen.add(key(row));saved.push(row);
 }
}
