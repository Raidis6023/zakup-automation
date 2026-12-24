"use server";

import {canImportSalesHistory} from "@/lib/marketplace-sales/import-access";
import {createAdminClient} from "@/lib/supabase/admin";
import {validatePeriod,type PromotionPeriod} from "@/lib/ozon/promotion-period";

export async function importPromotion(input:PromotionPeriod){
 if(!await canImportSalesHistory())return {ok:false,message:"Требуются права администратора."};
 let statement:PromotionPeriod;
 try{statement=validatePeriod(input);}
 catch{return {ok:false,message:"Проверьте даты, SKU и суммы отчёта."};}
 const {from,to,rows}=statement;
 if(to>=new Date(Date.now()+7*3600000).toISOString().slice(0,10))
   return {ok:false,message:"Выберите завершённый период."};
 const db=createAdminClient();
 const {error}=await db.from("ozon_promotion_periods").insert({account_key:"main",date_from:from,date_to:to,rows});
 if(!error)return {ok:true,message:"Сохранено строк рекламы: "+rows.length+". Период "+from+" — "+to+"."};
 if(error.code==="23505"){
   const prev=await db.from("ozon_promotion_periods").select("rows").eq("account_key","main")
     .eq("date_from",from).eq("date_to",to).single();
   if(!prev.error){
     const canonical=(list:PromotionPeriod["rows"])=>JSON.stringify(list.map(r=>[r.kind,r.sku,r.campaign,r.expense]).sort());
     if(canonical(validatePeriod({from,to,rows:prev.data.rows}).rows)===canonical(rows))
       return {ok:true,message:"Этот отчёт уже загружен. Повторной записи нет."};
     return {ok:false,message:"За этот период есть другой отчёт. Исходные данные сохранены."};
   }
 }
 return {ok:false,message:"Не удалось подтвердить запись. Повторите загрузку того же файла."};
}
