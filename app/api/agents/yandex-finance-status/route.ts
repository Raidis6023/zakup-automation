import {NextRequest,NextResponse} from 'next/server';
import {financeAccess} from '../../../../lib/yandex/finance-access';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function POST(req:NextRequest){try{
 const db=await financeAccess(undefined, "yandex", true),body=await req.json();
 const master=String(body.master_code??'').trim();
 if(!/^[A-Z0-9]{6}$/.test(master)||typeof body.discontinued!=='boolean')return NextResponse.json({error:'Проверьте код товара и значение флажка'},{status:400});
 const {data:listing,error:mappingError}=await db.from('yandex_products').select('id').eq('master_code',master).limit(1).maybeSingle();if(mappingError)throw mappingError;
 if(!listing)return NextResponse.json({error:'Не найден товар ЯМ с этим ЕНОТ'},{status:400});
 const {data:saved,error}=await db.rpc('sku_list_set_discontinued',{
  p_master:master,p_market:'yandex_market',p_discontinued:body.discontinued,
 });
 if(error)throw error;
 if(!saved)return NextResponse.json({error:'Измените статус товара в списке артикулов.'},{status:409});
 return NextResponse.json({ok:true,master_code:master,discontinued:body.discontinued},{headers:{'Cache-Control':'private,no-store'}});
 }catch(e){const error=e instanceof Error?e.message:'Не удалось сохранить статус';return NextResponse.json({error},{status:error==='Требуется авторизация'?401:error.startsWith('Недостаточно прав')?403:500});}}
