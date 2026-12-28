import {readChinaPlanProducts,procurementDay} from "@/lib/procurement/china-data";
import {cargoWeight,payloadKg,recommendDispatch,dateAt} from "@/lib/procurement/china-plan";
import type {Db} from "./server";
import {publish,type Event} from "./publish";

export async function buying(db:Db){
 const {data}=await db.rpc("get_china_dashboard").throwOnError();
 const day=procurementDay(),run=data?.run;
 const list:Event[]=[];
 const add=(kind:Event["kind"],title:string,body:string)=>list.push({kind,title,body,href:"/zakup",token:"purchase:"+day+":"+kind});
 if(!run?.sales_date_to||run.sales_date_to<dateAt(day,-1)){
  add("stock","Закуп · Проверьте свежесть продаж",run?.sales_date_to?"Последний расчёт по "+run.sales_date_to:"Нет актуального расчёта");
 }else{
  const products=(await readChinaPlanProducts(run.id,data.items)).filter(p=>!p.seasonal);
  const missing=products.filter(p=>!(p.cartonKg>0&&p.cartonM3>0&&p.cartonUnits>0));
  if(missing.length)add("packing","Недостаточно данных об упаковке","Проверьте вес, объём и вложимость · "+missing.length+" поз. · "+missing.slice(0,4).map(p=>p.article).join(", "));
  const plans=recommendDispatch(day,products.filter(p=>!missing.includes(p)));
  const plan=plans.best??plans.current[0];
  const gaps=plan.lines.filter(x=>x.firstGap);
  if(gaps.length)add("stock","Риск дефицита до поставки",gaps.length+" поз. · "+gaps.slice(0,4).map(x=>x.product.article).join(", "));
  const mass=cargoWeight(plan.lines.map(x=>({cartons:x.cartons,kg:x.product.cartonKg})));
  if(mass.kg>=payloadKg)add("weight","Достигнут предел веса",mass.kg+" кг · Проверьте состав транспорта");
  if(plans.best&&!mass.overweight&&!mass.missing)add("plan","Расчёт закупа готов к проверке",plan.volume.toFixed(2)+" м³ · "+mass.kg+" кг");
 }
 await publish(db,list);
}
const labels:Record<string,string>={sent_to_ved:"Передан в ВЭД",ved_in_work:"Принят в работу",returned_for_edit:"Возвращён на доработку",production_confirmed:"В производстве",in_transit:"В пути",arrived:"Прибыл"};
export async function orders(db:Db){
 const {data}=await db.from("ved_orders").select("id,order_number,workflow_status,first_sent_to_ved_at,production_handoff_date,planned_lead_days,expected_arrival_date,actual_arrival_date,transit_departure_date").is("china_archive_reason",null).in("workflow_status",Object.keys(labels)).throwOnError();
 const day=procurementDay(),list:Event[]=[];
 for(const o of data??[]){
  const status=o.workflow_status,href="/ved/orders/"+o.id,token="order:"+o.id;
  const title="ВЭД · "+o.order_number;
  if(status==="arrived"&&(!o.actual_arrival_date||o.actual_arrival_date<dateAt(day,-1)))continue;
  const due=status==="production_confirmed"&&o.production_handoff_date&&o.planned_lead_days?dateAt(o.production_handoff_date,o.planned_lead_days):
   status==="in_transit"?o.expected_arrival_date:null;
  const late=!!due&&due<day&&!o.actual_arrival_date;
  const body=[labels[status],due?(late?"Срок прошёл "+due:"План "+due):null,o.actual_arrival_date].filter(Boolean).join(" · ");
  list.push({kind:due||status==="arrived"?"delivery":"order",href,title,body,token,rev:status+":"+body,critical:late});
  if(status==="in_transit")list.push({kind:"documents",title,body:"Заказ в пути. Проверьте комплект документов.",token:token+":docs",href:"/ved/documents"});
 }
 await publish(db,list);
}
