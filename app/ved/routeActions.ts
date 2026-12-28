"use server";
import { workActor } from "@/lib/workspace/server";
import { level } from "@/lib/workspace/policy";
import { revalidatePath } from "next/cache";

const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export async function changeRoute(id:string,version:string,action:string,fields:Record<string,string>) {
 const who=await workActor();
 if(!who || !level(who.scope,"orders"))return {error:"Нет доступа к заказу."};
 if(!uuid.test(id)||!version||!Number.isFinite(Date.parse(version))||!fields||typeof fields!=="object"||
    Object.entries(fields).some(([k,v])=>!["item","date","reason","name","vehicle"].includes(k)||typeof v!=="string"||v.length>1500))
   return {error:"Проверь поля заказа."};
 const {data,error}=await who.db.rpc("ved_route_change",{p_order:id,p_actor:who.id,p_version:version,p_action:action,p_data:fields});
 if(error)return {error:error.code==="P0001"?error.message:error.code==="23505"?"Копия уже есть в черновиках.":"Не удалось выполнить действие. Проверь данные и обнови заказ."};
 for(const path of ["/ved/orders","/ved/orders/"+id,"/zakup","/zakup/order"]) revalidatePath(path);
 return {href:action==="copy"?"/zakup/order/"+data:action==="purge"?"/ved/orders":null};
}
