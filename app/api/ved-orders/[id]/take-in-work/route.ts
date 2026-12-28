import { workActor } from "@/lib/workspace/server";
import { level } from "@/lib/workspace/policy";
import { recordBusiness } from "@/lib/usage/server";
import { revalidatePath } from "next/cache";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fail = (error:string,status=400) => Response.json({ok:false,error},{status});

export async function POST(request:Request, context:{params:Promise<{id:string}>}) {
  const who = await workActor();
  if (!who || who.scope.role!=="ved" || level(who.scope,"orders")!==2)
    return fail("Недостаточно прав",403);
  const origin=request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host!==request.headers.get("host"))
    return fail("Недопустимый источник запроса",403);
  const {id}=await context.params;
  const body=await request.json().catch(()=>null);
  if (!uuid.test(id) || !body || typeof body.version!=="string" || !Number.isFinite(Date.parse(body.version)))
    return fail("Обновите карточку заказа");
  const {db}=who;
  const {data:order,error}=await db.from("ved_orders")
    .select("workflow_status,created_by_name,updated_at,china_archive_reason")
    .eq("id",id).maybeSingle();
  if(error || !order || order.china_archive_reason || order.created_by_name==="Импорт внешних заказов")
    return fail("Заказ недоступен",404);
  if(order.updated_at!==body.version) return fail("Заказ изменился. Обновите страницу.",409);

  if(body.action==="take") {
    if(order.workflow_status!=="sent_to_ved") return fail("Заказ уже не ожидает принятия",409);
    const {data:name,error:profileError}=await db.rpc("ved_order_manager",{p_id:who.id});
    if(profileError || !name) return fail("Не удалось определить имя менеджера ВЭД",403);
    const {data:result,error:takeError}=await db.rpc("take_ved_order_in_work",{
      p_order_id:id,p_actor_name:name,p_actor_user_id:who.id,p_actor_role:"ved"
    });
    if(takeError || result?.ok!==true) return fail("Не удалось принять заказ. Обновите список и проверьте статус.",409);
    recordBusiness(who.id,"ved.accept","accept",id);
  } else if(body.action==="assign" || body.action==="return") {
    const assign=body.action==="assign";
    const note=typeof body.reason==="string"?body.reason.trim():"";
    if(note.length>1500) return fail("Комментарий длиннее 1500 символов");
    if(assign && (typeof body.next!=="string" || !uuid.test(body.next))) return fail("Выберите ответственного");
    if(!assign && (!note || !Array.isArray(body.items) || !body.items.length ||
        body.items.some((x:unknown)=>typeof x!=="string" || !uuid.test(x))))
      return fail("Выберите позиции и укажите причину возврата");
    const {error:failed}=await db.rpc("ved_order_decide",{
      p_order:id,p_actor:who.id,p_version:body.version,p_action:body.action,
      p_next:assign?body.next:null,p_items:assign?[]:body.items,p_reason:note
    });
    if(failed) return fail(failed.code==="P0001"?failed.message:"Не удалось изменить заказ. Проверьте права и статус.",409);
  } else return fail("Неизвестное действие");

  for(const path of ["/ved","/ved/orders","/ved/orders/"+id,"/zakup/order","/zakup/order/"+id])
    revalidatePath(path);
  return Response.json({ok:true});
}
