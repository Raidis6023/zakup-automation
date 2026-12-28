import {level,marketOf,marketLevel,type Scope,markets} from "@/lib/workspace/policy";
import {events,type Kind} from "./model";

export function eligible(s:Scope,k:Kind,market?:string|null){
 const role=s.role, analyst=role==="analyst", mp=marketOf(market);
 const financial=!!level(s,"management")||(mp?!!marketLevel(s,mp,"financier"):Object.keys(markets).some(m=>marketLevel(s,m,"financier")));
 switch(events[k][0]){
  case "sync":return s.admin;
  case "purchase":return level(s,"purchase")>=2;
  case "ved":return !!level(s,"orders")&&(k!=="documents"||!!level(s,"documents"))&&role!=="category_manager";
  case "finance":
   if(k==="enot")return !!level(s,"sku")&&(analyst||role==="category_manager"&&!!s.market&&(!market||s.market===mp));
   if(k==="cost")return analyst&&financial||role==="ved"&&!!level(s,"registry");
   if(k==="mayak")return analyst&&financial||role==="procurement"&&!!level(s,"sku");
   return (analyst||role==="manager"||k==="duplicate"&&s.admin&&(!s.market||!market||s.market===mp))&&financial;
  default:return !!role||s.admin;
 }
}
export function eventKind(kind:string,category:string):Kind{
 if(Object.hasOwn(events,kind))return kind as Kind;
 if(category==="sync")return "failure";
 if(category==="tasks")return "task";
 if(category==="notes")return "reminder";
 if(category==="messenger")return "discussion";
 if(kind.startsWith("access_"))return "access";
 return "system";
}
