import "server-only";
import { workActor } from "@/lib/workspace/server";
import { level } from "@/lib/workspace/policy";
import type { ReviewData } from "../VedTakeInWorkPanel";

export async function orderReview(id:string): Promise<ReviewData|null> {
  if(!/^[a-f0-9-]{36}$/i.test(id))return null;
  const who=await workActor();
  if(!who || !level(who.scope,"orders"))return null;
  const {db}=who;
  const {data,error}=await db.from("ved_order_decisions")
    .select("id,action,actor_name,previous_name,next_name,reason,positions,created_at")
    .eq("order_id",id).order("id",{ascending:false});
  const result:ReviewData={actor:who.id,people:[],events:data??[]};
  if(error)result.error="Не удалось загрузить историю назначений и возвратов.";
  const [history,held,bridge,closed,initial]=await Promise.all([
    db.from("ved_supply_events").select("id,order_id,target_id,item_id,article,units,kind,previous,current_values,employee,note,happened_at")
      .or("order_id.eq."+id+",target_id.eq."+id).order("id",{ascending:false}),
    db.from("ved_supplier_reserves").select("*").eq("order_id",id),
    db.from("ved_pending_arrivals").select("id").eq("id",id).maybeSingle(),
    db.from("ved_orders").select("ved_closed_at").eq("id",id).maybeSingle(),
    db.from("ved_order_items").select("id,analyst_units").eq("ved_order_id",id),
  ]);
  if(history.error||held.error||bridge.error||closed.error||initial.error)result.error="Не удалось загрузить историю условий и отгрузок.";
  else result.supply={events:history.data,held:held.data,pending:!!bridge.data,closed:!!closed.data?.ved_closed_at,
    initial:Object.fromEntries(initial.data.map(r=>[r.id,r.analyst_units]))};
  const [route,profile]=await Promise.all([
    db.from("ved_route_history").select("action,employee,note,happened_at").eq("order_id",id).order("id",{ascending:false}),
    db.from("work_role_access").select("admin_level").eq("user_id",who.id).maybeSingle()
  ]);
  if(route.error)result.error="Не удалось загрузить историю движения";
  result.history=route.data??[];
  result.senior=profile.data?.admin_level==="senior_admin";
  if(who.scope.role==="ved" && level(who.scope,"orders")===2){
    const access=await db.from("work_role_access").select("user_id")
      .eq("system_role","ved").eq("is_blocked",false);
    if(access.error)result.error="Не удалось загрузить список менеджеров.";
    if(access.data?.length) {
      const profiles=await db.from("app_profiles").select("id,first_name,last_name")
        .in("id",access.data.map(x=>x.user_id)).order("last_name");
      if(profiles.error)result.error="Не удалось загрузить список менеджеров.";
      result.people=(profiles.data??[]).map(x=>({id:x.id,name:[x.first_name,x.last_name].filter(Boolean).join(" ").trim()})).filter(x=>x.name);
    }
  }
  return result;
}
