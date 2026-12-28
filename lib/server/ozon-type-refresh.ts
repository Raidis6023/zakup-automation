import {getOzonCredentials} from '../integrations/secrets';
import {reserveSellerSlot,noteSellerLimit,observeSellerQuota} from './ozon-seller-limits';
import type {createAdminClient} from '../supabase/admin';

type Row={id?:string|number;type_id?:string|number;name?:string;description?:string};
type Reply={accrual_types?:Row[];result?:{accrual_types?:Row[]}|Row[]};

// Executed by authorized import workers only. A failed refresh never blocks the ledger.
export async function refreshOzonTypes(db:ReturnType<typeof createAdminClient>,day:string|null=null){
 const path='/v1/finance/accrual/types';
 try{
  const claim=await db.rpc('ozon_type_check',{p_day:day});
  if(claim.error)throw claim.error;
  if(!claim.data)return;
  const {sellerClientId:client,sellerApiKey:key}=await getOzonCredentials();
  if(!client||!key)throw Error('Missing Seller credentials');
  await reserveSellerSlot(path);
  const response=await fetch('https://api-seller.ozon.ru'+path,{method:'POST',cache:'no-store',
   headers:{'Client-Id':client,'Api-Key':key,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(17000)});
  if(response.status===429)throw noteSellerLimit(path,response);
  if(!response.ok)throw Error('HTTP '+response.status);
  observeSellerQuota(path,response);
  const reply=await response.json() as Reply;
  const rows=reply.accrual_types??(Array.isArray(reply.result)?reply.result:reply.result?.accrual_types);
  if(!Array.isArray(rows)||!rows.length)throw Error('Missing accrual_types');
  const types=rows.map(x=>({type_id:String(x.id??x.type_id??'').trim(),name:x.name?.trim(),description:x.description?.trim()}))
    .filter(x=>/^\d+$/.test(x.type_id)&&(x.name||x.description));
  const saved=await db.rpc('ozon_type_publish',{p_token:claim.data,p_types:types});
  if(saved.error)throw saved.error;
 }catch(error){console.warn('Ozon service dictionary unavailable',error instanceof Error?error.message:'database error');}
}
