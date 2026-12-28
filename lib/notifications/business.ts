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
// Order transitions publish atomically in PostgreSQL. Poll only overdue milestones.
export async function orders(db:Db){
 await db.rpc("ved_deadlines").throwOnError();
}
