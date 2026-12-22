import { finance, scopeFor } from "../workspace/policy";
import {createClient} from '../supabase/server';
import {createAdminClient} from '../supabase/admin';
export async function financeAccess(request?: Request, market?:string|null, write=false, report=false){
 if(request){
  const token=request.headers.get('authorization');
  if(token&&((process.env.CRON_SECRET&&token==='Bearer '+process.env.CRON_SECRET)||
    (process.env.YANDEX_FINANCE_CRON_SECRET&&token==='Bearer '+process.env.YANDEX_FINANCE_CRON_SECRET)))
   return createAdminClient();
 }
 return (await financeSession(market,write,report)).db;
}
export async function financeSession(market?:string|null, write=false, report=false){
 const session=await createClient();const {data:verified,error:authError}=await session.auth.getClaims();
 const claims=verified?.claims;
 const user=!authError&&claims?.sub?{id:claims.sub}:null;
 if(!user)throw new Error('Требуется авторизация');
 const db=createAdminClient(user.id);const {data,error}=await db.from('app_user_access').select('system_role,category_marketplace,admin_level,is_blocked').eq('user_id',user.id).maybeSingle();
 const scope=scopeFor(data);
 if(error || (market===undefined ? scope.role!=="manager" : !finance(scope,market,write) || (!report && scope.role==="manager")))throw new Error('Недостаточно прав для финансовой аналитики');
 return {db, userId:user.id, sessionId:claims?.session_id ?? claims?.iat};
}
