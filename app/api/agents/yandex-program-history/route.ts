import {financeSession} from '@/lib/yandex/finance-access';
import {validDate} from '@/lib/yandex/finance';
import {savePrograms} from '@/lib/yandex/finance-orders';
import {getIntegrationSecret} from '@/lib/integrations/secrets';

export const runtime='nodejs';
export const maxDuration=180;
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});

export async function POST(req:Request){
 if(req.headers.get('sec-fetch-site')!=='same-origin'||!req.headers.get('content-type')?.startsWith('application/json'))
  return reply({error:'Откройте настройки финансиста.'},403);
 const session=await financeSession("ozon",true).catch(()=>null);
 if(!session)return reply({error:'Нужны права администратора.'},403);
 const {db}=session;
 const {from,to,after=''}=await req.json().catch(()=>null)??{};
 const yesterday=new Date(Date.now()+7*3600000-86400000).toISOString().slice(0,10);
 if(typeof from!=='string'||typeof to!=='string'||!validDate(from)||!validDate(to)||from>to||to>yesterday||
    Date.parse(to)-Date.parse(from)>6*86400000||typeof after!=='string'||!/^\d{0,16}$/.test(after))
  return reply({error:'Нужен период до семи полных дней.'},400);
 try{
  const args={p_from:from,p_to:to};
  const repair=after?null:await db.rpc('ym_restore_verified_days',args);
  if(repair?.error)return reply({error:'Не удалось сверить дневные строки ЯМ. Код '+repair.error.code},422);
  const pending=await db.rpc('ym_pending_programs',{...args,p_after:after});
  if(pending.error)return reply({error:'Не удалось получить заказы для сверки. Код '+pending.error.code},422);
  const ids:string[]=pending.data.map((row:{id:string})=>row.id);
  const batch=ids.slice(0,250);
  let fby=0,fbs=0,other=0;
  if(batch.length){
   const src=await db.from('yandex_finance_reports').select('business_id').eq('status','ready')
    .not('business_id','is',null).order('completed_at',{ascending:false}).limit(1).maybeSingle();
   const business=String(src.data?.business_id??'');
   if(src.error||!/^\d+$/.test(business))return reply({error:'Нет привязки финансов к кабинету ЯМ.'},422);
   const keys=[...new Set((await getIntegrationSecret('yandex_api_key_full')??'').split(/\r?\n/).map(k=>k.trim()).filter(Boolean))];
   if(keys.length!==1)return reply({error:'Проверьте подключение Яндекса.'},422);
   for(let i=0;i<batch.length;i+=50){
    const part=batch.slice(i,i+50);
    if(!part.every(x=>Number.isSafeInteger(Number(x))))throw Error('orderId');
    const requested=new Set(part),seenTokens=new Set<string>();
    let token='';
    do{
     const params=new URLSearchParams({limit:'50'});
     if(token)params.set('pageToken',token);
     const response=await fetch('https://api.partner.market.yandex.ru/v1/businesses/'+business+'/orders?'+params,{
      method:'POST',headers:{'Api-Key':keys[0],'Content-Type':'application/json'},cache:'no-store',
      redirect:'error',signal:AbortSignal.timeout(18000),body:JSON.stringify({orderIds:part.map(Number)})});
     if(!response.ok)return reply({error:'Получение схем заказов ЯМ · HTTP '+response.status},502);
     const payload=await response.json();
     const rows=await savePrograms(db,payload,requested);
     for(const row of rows){
      requested.delete(row.order_id);
      if(row.program==='FBY')fby++;
      else if(row.program==='FBS')fbs++;
      else other++;
     }
     token=payload.paging?.nextPageToken??'';
     if(token&&(seenTokens.has(token)||seenTokens.size>=5))throw Error('paging');
     seenTokens.add(token);
    }while(token&&requested.size);
   }
  }
  return reply({next:ids.length>batch.length?batch.at(-1):null,fby,fbs,other,
    unknown:batch.length-fby-fbs-other,restored:repair?.data?.restored??0,unresolved:repair?.data?.unresolved??[]});
 }catch{
  return reply({error:'Не удалось закончить сверку ЯМ. Подтверждённые заказы сохранены, можно продолжить.'},502);
 }
}
