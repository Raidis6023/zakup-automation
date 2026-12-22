"use server";
import {workActor} from "@/lib/workspace/server";
import {marketOf,level} from "@/lib/workspace/policy";
import {profileNames} from "@/lib/sandbox/profiles";

export async function priceInbox(){
  const actor=await workActor();
  if(!actor || !level(actor.scope,"analytics") || !(actor.scope.market || actor.scope.role==="manager" || actor.scope.role==="analyst"))
    throw Error("Доступ закрыт");
  const analyst=actor.scope.role==="analyst";
  let query=actor.db.from("unit_price_versions")
    .select("id,owner_id,article,model,state,note,original,proposal,updated_at");
  query=analyst?query.eq("state","sent"):query.eq("owner_id",actor.id);
  if(actor.scope.market){
    const key=actor.scope.market==="ozon"?"ozon":actor.scope.market==="wildberries"?"wb":"ym";
    query=query.like("model",key+"-%");
  }
  const {data,error}=await query.order("updated_at",{ascending:false}).limit(100);
  if(error)throw Error("Не удалось открыть список вариантов");
  const names=await profileNames(actor.db,(data??[]).map(v=>v.owner_id));
  return (data??[]).filter(v=>!actor.scope.market||marketOf(v.model.split("-")[0])===actor.scope.market).map(v=>({
    id:String(v.id),name:names.get(v.owner_id),article:String(v.article),model:String(v.model),state:String(v.state),
    note:String(v.note??""), before:v.original.priceRub as number|null, after:v.proposal.priceRub as number|null,
    oldProfit:v.original.profitRub as number|null, profit:v.proposal.profitRub as number|null,
  }));
}

export async function decidePrice(id:string,state:string,comment:string){
  const actor=await workActor();
  if(!actor || !level(actor.scope,"analytics") || typeof id!=="string" || typeof comment!=="string" || comment.length>500 ||
    !(state==="sent"?actor.scope.market || actor.scope.role==="manager":
      actor.scope.role==="analyst" && ["accepted","returned","declined"].includes(state)))return "Действие недоступно";
  if(state==="returned"&&!comment.trim())return "Укажите, что нужно доработать.";
  const {error}=await actor.db.rpc("unit_price_decision",{p_actor:actor.id,p_id:id,p_state:state,p_note:comment.trim()||null});
  if(error)return error.message.includes("stale proposal") ? "Исходный расчёт изменился. Верните вариант на доработку." : "Не удалось изменить статус. Обновите список.";
  return null;
}
