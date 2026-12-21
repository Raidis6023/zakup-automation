import { MARKETPLACES, marketplaceSections } from "../../app/ui/marketplace-navigation";
import { catalog } from "./catalog";
import { dayAt, dayMs, shift } from "./report";
import { routeTool } from "./routes";

type Scope = {key:string; label:string; group:string; ids:string[]; market?:string; prefix?:string};
export const scopes:Scope[]=[];
function add(group:string,key:string,label:string,ids:string[],market?:string,prefix?:string) {
  scopes.push({group,key,label,ids,market,prefix});
}
const ids=(prefix:string)=>catalog.filter(t=>t.id.startsWith(prefix)).map(t=>t.id);
add("Весь сайт","all","Весь сайт",catalog.map(t=>t.id));
const sections="Разделы";
add(sections,"home","Главная",["home.summary"]);
add(sections,"sku","Список артикулов",ids("sku."));
add(sections,"proc","Закуп",[...ids("proc."),...ids("stock.")]);
add(sections,"ved","ВЭД",ids("ved."));
add(sections,"manager","Руководство",["manager.summary"]);
add(sections,"analytics","Аналитика",ids("unit."));
for (const {label,slug} of MARKETPLACES) {
  const market=slug.replace("-","_");
  const list=marketplaceSections(slug).map(item=>({...item,id:routeTool("/"+slug+"/"+item.path)!.id}));
  const mpIds=(id:string)=>id==="mp.finance"?[id,"mp.ads"]:[id];
  add(sections,slug,label,[...list.flatMap(item=>mpIds(item.id)),"mp.cover_test","mp.keywords"],market);
  for(const item of list)add("Подразделы",slug+"/"+item.path,label+" · "+item.label,mpIds(item.id),market);
}
add(sections,"messenger","Мессенджер",["settings.appearance"],undefined,"wallpaper.");
add(sections,"tasks","Задачи",["task.manage"]);
add(sections,"admin","Администрирование",ids("admin."));
add("Подразделы","ved/orders","ВЭД · Заказы",["ved.accept","ved.order"]);
add("Подразделы","ved/registry","ВЭД · Реестр товаров и расчётов",["ved.registry","ved.cost"]);
add("Подразделы","proc/order","Закуп · Сформировать заказ",["proc.draft","proc.handoff"]);
add("Подразделы","proc/demand","Закуп · Расчёт потребности",["proc.demand","proc.transport"]);
add("Подразделы","manager/finance","Руководство · Финансы",["manager.summary"]);
add("Подразделы","analytics/reference","Аналитика · Справочник",["unit.tariffs"]);
add("Функции","palette","Палитра сайта",["settings.appearance"],undefined,"palette.");
add("Функции","wallpaper","Фон переписки",["settings.appearance"],undefined,"wallpaper.");
for(const t of catalog){
  if(t.id.startsWith("chat.")||t.state==="disabled")continue;
  const parent=({ved:"ВЭД",unit:"Аналитика",proc:"Закуп",admin:"Администрирование"} as Record<string,string>)[t.id.split(".")[0]];
  const sub=parent&&["ved.offer","ved.docs","ved.reference","unit.scenario","proc.reference"].includes(t.id);
  add(sub?"Подразделы":"Функции","tool:"+t.id,(parent?parent+" · ":"")+t.name,[t.id]);
}
export type Reset={scope:string;from:number;until:number};
export function parseReset(body:Record<string,unknown>,now=Date.now()):Reset|null {
  const {scope,period,from,to}=body;
  if(typeof scope!=="string"||!scopes.some(s=>s.key===scope))return null;
  if(period==="custom"){
    const valid=(d:unknown):d is string=>typeof d==="string"&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&shift(d,0)===d;
    if(!valid(from)||!valid(to)||from>to||to>dayAt(now)||from<shift(dayAt(now),-390))return null;
    const start=Date.parse(from+"T00:00:00+07:00");
    return {scope,from:start,until:Math.min(now,Date.parse(to+"T00:00:00+07:00")+dayMs-1)};
  }
  if(period!=="24h"&&period!=="7d"&&period!=="28d")return null;
  return {scope,from:now-(period==="24h"?1:period==="7d"?7:28)*dayMs,until:now};
}
export function matchesReset(r:Reset,e:{ts:number;feature:string;market:string;action:string}) {
  if(e.ts<r.from||e.ts>r.until)return false;
  if(r.scope==="all")return true;
  const s=scopes.find(s=>s.key===r.scope);
  return !!s&&s.ids.includes(e.feature)&&(!s.market||s.market===e.market)&&(!s.prefix||e.action.startsWith(s.prefix));
}
