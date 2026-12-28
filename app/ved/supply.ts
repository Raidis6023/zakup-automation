"use server";
import { revalidatePath } from "next/cache";
import { workActor } from "@/lib/workspace/server";
import { level } from "@/lib/workspace/policy";

type Terms={qty:number;moq:number|null;price:number|null};
export type Reserve={item_id:string;order_id:string;order_number:string|null;title:string|null;article:string|null;remaining:number;held:number;supplier:string};
type Entry={id:number;kind:string;order_id:string;target_id:string|null;item_id:string|null;article:string|null;units:number|null;
  previous:Terms|null;current_values:Terms|null;employee:string;note:string|null;happened_at:string};
export type SupplyState={initial:Record<string,number|null>;events:Entry[];held:Reserve[];pending:boolean;closed:boolean};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function supplierBalances(){
  const operator=await workActor();
  if(!operator||!level(operator.scope,"orders"))return null;
  const {data,error}=await operator.db.from("ved_supplier_reserves").select("*").gt("remaining",0).order("item_id");
  return error?null:data as Reserve[];
}

export async function supplyAction(input:{order:string;action:"terms"|"dispatch"|"hold"|"close";
 item?:string;target?:string;units?:number;moq?:number;note?:string;expected?:Terms}){
  const who=await workActor();
  if(!who||who.scope.role!=="ved"||level(who.scope,"orders")!==2)return "Недостаточно прав.";
  if(!input||!uuid.test(input.order)||!["hold","dispatch","terms","close"].includes(input.action)||
    (input.action!=="close"&&(!uuid.test(input.item??"")||!Number.isSafeInteger(input.units)||Number(input.units)<1))||
    (input.action==="dispatch"&&!uuid.test(input.target??"")))return "Проверь количество и заказ.";
  const {error}=await who.db.rpc("ved_supply_change",{p_actor:who.id,p_order:input.order,p_action:input.action,
    p_item:input.item??null,p_target:input.action==="dispatch"?input.target:null,p_units:input.units??null,
    p_moq:input.moq??null,p_note:input.note??null,p_expected:input.expected??null});
  if(error)return error.code==="P0001"?error.message:"Не удалось сохранить. Обнови заказ и проверь данные.";
  for(const path of ["/ved","/ved/orders","/ved/orders/"+input.order,"/zakup"])revalidatePath(path);
  return "";
}
