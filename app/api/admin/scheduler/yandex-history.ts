import {createAdminClient} from '@/lib/supabase/admin';
import {exclusiveOperation,busyResponse} from '@/lib/server/operation-guard';
import {validDate} from '@/lib/yandex/finance';
import {repairBatch} from '@/lib/yandex/cancellation-repair';
import {readFinance} from '@/lib/yandex/finance-cache';

const reply=(body:object,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});

// Called only after the same checks as other administrator scheduler commands.
// Return coverage counts, not private order details, costs or financial amounts.
export async function reconcileHistory(input:{deliveries?:boolean;prior?:boolean;recent?:boolean;from?:unknown;to?:unknown;after?:unknown}){
 const {from,to,after=''}=input;
 const yesterday=new Date(Date.now()+7*3600000-86400000).toISOString().slice(0,10);
 return exclusiveOperation('ym-cancellation-check',async()=>{
  const db=createAdminClient();
  try{
   if(input.deliveries===true){
    const {refreshDeliveries}=await import('@/lib/yandex/delivery-import');
    if(from!==undefined||to!==undefined){
     if(typeof from!=='string'||typeof to!=='string'||!validDate(from)||!validDate(to)||from>to||to>yesterday||
       Date.parse(to)-Date.parse(from)>30*86400000)return reply({error:'Выберите до 31 полного дня.'},400);
     return reply(await refreshDeliveries(db,yesterday,false,{from,to}));
    }
    return reply(await refreshDeliveries(db,yesterday,input.prior===true));
   }
   if(from===undefined&&to===undefined){
    const days:string[]=[];
    for(let i=0;;i+=500){
     const page=await db.rpc('ym_finance_history_days').order('day',{ascending:false}).range(i,i+499);
     if(page.error)throw page.error;
     for(const row of page.data)if(row.day<=yesterday)days.push(row.day);
     if(page.data.length<500)break;
    }
    const start=new Date(Date.UTC(Number(yesterday.slice(0,4)),Number(yesterday.slice(5,7))-2,1)).toISOString().slice(0,10);
    return reply({days:input.recent?days.filter(day=>day>=start):days});
   }
   if(typeof from!=='string'||typeof to!=='string'||!validDate(from)||!validDate(to)||from>to||to>yesterday||
      Date.parse(to)-Date.parse(from)>6*86400000||typeof after!=='string'||!/^\d{0,16}$/.test(after))
    return reply({error:'Выберите до семи полных дней.'},400);
   const batch=await repairBatch(db,from,to,after,AbortSignal.timeout(35000),true);
   if(batch.next)return reply(batch);
   // Profit is a derived view. Use the very same computation as the finance tab.
   const report=await readFinance(from,to).catch(()=>null);
   if(!report)return reply({...batch,split:true});
   const pending=new Set<string>();
   const blocked=report.rows.filter(row=>row.result===null);
   for(const row of blocked)for(const gap of row.dataGaps){
    const id=gap.match(/(?:стадия отмены FBS заказа |схема доставки для ТК Маяк: )(\d+)/)?.[1];
    if(id)pending.add(id);
   }
   return reply({...batch,blocked:blocked.length,pending:pending.size,
    legacy:report.legacyDeliveries,issues:report.deliveryIssues,rows:report.rows.length,days:report.daily.length,balanced:report.dailyReconciled,
    incompleteDays:report.daily.filter(d=>d.result===null).length});
  }catch(e){
   const status=e instanceof Error?e.message.match(/^Яндекс Маркет · HTTP \d{3}$/)?.[0]:undefined;
   if(input.deliveries===true&&status==='Яндекс Маркет · HTTP 403')
    return reply({waiting:false,denied:['отчёт о доставках']});
   if(input.deliveries===true&&status==='Яндекс Маркет · HTTP 429')return reply({waiting:true,limited:true});
   console.warn('[yandex] Сверка отмен',from,to,status??'Не завершена');
   return reply({error:(status??'Не удалось завершить сверку')+'. Полученные подтверждения сохранены. Повторите сверку.'},502);
  }
 },busyResponse);
}
