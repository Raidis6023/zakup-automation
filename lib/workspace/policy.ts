import { canonicalWorkspacePath } from "../../app/ui/workspace-breadcrumb-routes";
export const roles = {
  analyst: "Аналитик", procurement: "Менеджер по логистике", ved: "Менеджер ВЭД",
  category_manager: "Категорийный менеджер", manager: "Руководитель", marketing: "Маркетинг",
} as const;
export const roleCaption=(label?:string|null)=>label==="Закуп"?roles.procurement:label==="ВЭД"?roles.ved:label;
export type Role = keyof typeof roles;
export type Market = "ozon" | "wildberries" | "yandex_market";
export type Scope = { role: Role | null; market: Market | null; admin: boolean; permissions?: Permissions };
export const emptyScope: Scope = { role:null, market:null, admin:false };
export function marketOf(value: unknown): Market | null {
  switch(value) {
    case "ozon": return "ozon";
    case "wb": case "wildberries": return "wildberries";
    case "ym": case "yandex": case "yandex_market": case "yandex-market": return "yandex_market";
    default: return null;
  }
}
export function scopeFor(row: { system_role?:string; category_marketplace?:string; admin_level?:string; is_blocked?:boolean; permissions?:unknown } | null): Scope {
  if (!row || row.is_blocked !== false) return emptyScope;
  const role = Object.hasOwn(roles,row.system_role ?? "") ? row.system_role as Role : null;
  if(row.permissions!=null && (!editableRole(role)||!validPermissions(role,row.permissions))) return {...emptyScope, admin:row.admin_level==="senior_admin"||row.admin_level==="admin"};
  return { role, permissions:row.permissions??{}, market: role==="category_manager" ? marketOf(row.category_marketplace) : null,
    admin: row.admin_level==="admin" || row.admin_level==="senior_admin" };
}
export const editableRoles = ["analyst","procurement","ved","category_manager","manager"] as const;
export type EditableRole = typeof editableRoles[number];
export function editableRole(value:unknown):value is EditableRole {
  return editableRoles.some(role => role===value);
}
export const markets = {ozon:"Ozon",wildberries:"Wildberries",yandex_market:"Яндекс Маркет"} as const;
const marketLabels = {sales:"Выгрузка продаж",financier:"Финансы",supplies:"Поставки",heatmap:"Тепловая карта",repricer:"Репрайсер"} as const;
type MarketKey = keyof typeof marketLabels;
export type VedKey = "orders"|"offers"|"registry"|"documents"|"references";
type Key = "sku"|"purchase"|"analytics"|"management"|"widgets"|VedKey|`${Market}.${MarketKey}`;
export type Permissions = Partial<Record<Key,number>>;
export type Rule = {key:Key; group:string; label:string; levels:string[]; initial:number};
export function rulesFor(role:EditableRole):Rule[] {
  const analyst=role==="analyst", head=role==="manager", ved=role==="ved", cm=role==="category_manager", logistics=role==="procurement";
  const rules:Rule[]=[];
  function add(group:string,key:Key,label:string,initial:number,...levels:string[]){
    rules.push({key,group,label,initial,levels:["Нет доступа",...levels]});
  }
  add("Рабочее пространство","widgets","Финансовые виджеты",Number(head||analyst||cm),cm?"Свой маркетплейс":"Все четыре");
  add("Рабочее пространство","sku","Список артикулов",1,cm?"Свой маркетплейс":"Все площадки");
  add("Рабочее пространство","purchase","Закуп",analyst?3:head?2:cm?1:0,"Просмотр","Просмотр и расчёт",...(analyst?["Полный доступ"]:[]));
  if(!cm) add("Рабочее пространство","management","Руководство",Number(head),"Просмотр");
  if(analyst||cm||head) add("Рабочее пространство","analytics","Аналитика",1,analyst?"Полный доступ":"Просмотр и песочница");
  const names={orders:"Заказы",offers:"Коммерческие предложения",registry:"Реестр товаров и расчётов",documents:"Документы",references:"Справочник"};
  for(const key of Object.keys(names) as VedKey[]){
    const visible=analyst||head||(cm&&key!=="offers")||(logistics&&(key==="orders"||key==="documents"));
    add("ВЭД",key,names[key],ved?2:Number(visible),key==="documents"?"Просмотр, скачивание, избранное":"Просмотр",...(ved?["Полный доступ"]:[]));
  }
  for(const market of Object.keys(markets) as Market[]){
    const group=markets[market];
    const sales=head||logistics||cm;
    add(group,`${market}.sales`,marketLabels.sales,Number(sales),"Доступ");
    add(group,`${market}.financier`,marketLabels.financier,cm?2:Number(analyst),"Просмотр",...(cm?["Редактирование"]:[]));
    add(group,`${market}.supplies`,marketLabels.supplies,logistics?2:Number(sales),"Просмотр",...(logistics?["Создание и просмотр"]:[]));
    add(group,`${market}.heatmap`,marketLabels.heatmap,Number(cm),"Просмотр");
    if(cm) add(group,`${market}.repricer`,marketLabels.repricer,1,"Доступ");
  }
  return rules;
}
const definitions=new Map(editableRoles.map(role=>[role,new Map(rulesFor(role).map(rule=>[rule.key,rule]))]));
export function validPermissions(role:EditableRole,value:unknown):value is Permissions {
  if(!value||typeof value!=="object"||Array.isArray(value)) return false;
  return Object.entries(value).every(([key,n])=>{
    const rule=definitions.get(role)?.get(key as Key);
    return !!rule && typeof n==="number" && Number.isInteger(n) && n>=0 && n<rule.levels.length;
  });
}
export function level(s:Scope,key:Key):number {
  if(!editableRole(s.role)) return s.role==="marketing" && key==="sku" ? 1 : 0;
  if(s.role==="category_manager" && (!s.market || (key.includes(".")&&!key.startsWith(s.market+"."))))return 0;
  const rule=definitions.get(s.role)?.get(key);
  if(!rule)return 0;
  const n=s.permissions?.[key]??rule.initial;
  return Number.isInteger(n)&&n>=0&&n<rule.levels.length?n:0;
}
export function marketLevel(s:Scope,market:unknown,key:MarketKey) {
  const mp=marketOf(market);
  return mp?level(s,`${mp}.${key}`):0;
}
export function homeWidgets(scope:Scope) {
  if(!level(scope,"widgets")) return [];
  if (scope.market) return [scope.market==="yandex_market" ? "yandex-market" as const : scope.market];
  return ["all","ozon","wildberries","yandex-market"] as const;
}
export function finance(s:Scope, market:unknown, write=false) {
  const mp=marketOf(market);
  if(!mp)return false;
  if(write) return marketLevel(s,mp,"financier")===2;
  return !!(marketLevel(s,mp,"financier")||level(s,"management")||(level(s,"widgets")&&(!s.market||s.market===mp)));
}
const within=(path:string,base:string)=>path===base || path.startsWith(base+"/");
export function pageAllowed(s:Scope, path:string, query?:URLSearchParams):boolean {
  path=canonicalWorkspacePath(path);
  if (within(path,"/admin") || within(path,"/sandbox")) return s.admin;
  if (path==="/" || ["/login","/set-password","/request-access","/auth","/settings","/profile","/tasks","/messenger"].some(x=>within(path,x))) return true;
  if (path==="/sku-list") return !!level(s,"sku");
  if (within(path,"/manager")) return !!level(s,"management");
  if (within(path,"/zakup")) {
    const purchase=level(s,"purchase");
    return path==="/zakup" ? purchase>0 : path==="/zakup/reference" ? purchase>0 && (s.role!=="manager") : purchase===3;
  }
  if(within(path,"/ved/commercial-offers")) return !!level(s,"offers");
  if(within(path,"/ved/registry")) return !!level(s,"registry");
  if(within(path,"/ved/documents")) return !!level(s,"documents");
  if(within(path,"/ved/references")) return !!level(s,"references");
  if(within(path,"/ved")||within(path,"/ved-orders"))return !!level(s,"orders");
  if (within(path,"/analytics") || within(path,"/unit-economics")) return !!level(s,"analytics");
  if (path==="/finance/keywords") return !!marketLevel(s,query?.get("market"),"financier");
  if (["/stocks","/stock-import","/logistics-import","/responsible-storage-import"].includes(path)) return level(s,"purchase")===3;
  const [,market,section] = path.split("/");
  if(section==="fbw-supplies") return marketLevel(s,market,"supplies")===2;
  return !!marketLevel(s,market,(!section?"sales":section==="ab-test"?"heatmap":section) as MarketKey);
}
// Only browser traffic reaches this policy. Machine endpoints still authenticate their own credentials.
export function canEditSkuStatus(s: Scope) {
  return pageAllowed(s, "/sku-list") && (s.role === "analyst" || (s.role === "category_manager" && !!s.market));
}

export function apiAllowed(s:Scope,path:string,method:string,query:URLSearchParams):boolean {
  const read=method==="GET" || method==="HEAD";
  const {role:r, market:m}=s;
  const analyst=r==="analyst", head=r==="manager";
  const p=path.slice(5);
  if (p.startsWith("admin/")) return s.admin;
  if (/^(home\/|registration\/|usage$|cbr-rates$)/.test(p)) return true;
  if (p === "sku-list/status" && !read) return canEditSkuStatus(s);
  if (p.startsWith("sku-list/")) return pageAllowed(s,"/sku-list") && (!m || !p.endsWith("new-products"));
  if (p==="manager/catalog") return !!level(s,"management") && read;
  if (p.startsWith("ved-orders/")) {
    const orders=level(s,"orders");
    if(!orders)return false;
    if(read)return true;
    const preparation=/\/(handoff|add-items|preparation|preparation-block|moq-review|terms|import-excel)$/.test(p)||p.includes("/excel-photo/");
    return (orders===2&&!preparation) || (level(s,"purchase")===3&&(preparation||p==="ved-orders/create"));
  }
  if (p==="ved-documents") return !!level(s,"documents"); // includes personal stars, checked in handler
  if (p.startsWith("ved-")) {
    const key=p.startsWith("ved-commercial-offers")?"offers":p.startsWith("ved-tariffs")?"references":"registry";
    return level(s,key)>=(read||p.endsWith("/export")?1:2);
  }
  if (p.startsWith("unit-economics")) {
    if(!level(s,"analytics"))return false;
    if(analyst) return true;
    if(!head && !m) return false;
    if(p==="unit-economics/proposals") return read || method==="POST";
    if(p==="unit-economics/prospective") return read || method==="PATCH";
    if(!read) return false;
    if(p.includes("mpstats")) return false;
    if(!m || p.endsWith("/photos")) return true;
    if(p.endsWith("wb-categories")) return m==="wildberries";
    if(p.endsWith("marketplace-categories")) return m===marketOf(query.get("market"));
    const kind=query.get("kind")??"meta";
    if(kind==="meta") return true;
    const key=query.get(kind==="rates"?"table":kind==="model"?"model":"market");
    return m===marketOf(key?.split("-")[0]);
  }
  if (p==="china-transport" || p==="china-order-preview" || /^(china\/|logistics-import|stock-import|responsible-storage)/.test(p)) return level(s,"purchase")===3;
  if (p.startsWith("agents/")) {
    if (p.startsWith("agents/finance-")) return read && !!marketLevel(s,query.get("market"),"financier");
    if (p==="agents/enot-finance" || p==="agents/yandex-program-history") return finance(s,"ozon",true);
    const match=/^agents\/(ozon|wb|yandex)-finance(.*)$/.exec(p);
    if(!match) return s.admin && p==="agents/ozon-performance-check";
    // Management charts read one compact Ozon report per day. No modes,
    // extra parameters or finance subroutes belong to this permission.
    if (p==="agents/ozon-finance" && method==="GET" && level(s,"management") &&
        query.size===3 && query.get("compact")==="1") {
      const day=query.get("from");
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day===query.get("to")) return true;
    }
    if (!marketLevel(s,match[1],"financier") && (match[2]||query.has("mode")||query.has("compact"))) return false;
    return finance(s,match[1],!read);
  }
  if (p==="marketplace-heatmap" || p==="marketplace-cover-tests") return !!marketLevel(s,query.get("market"),"heatmap") && (read||m===marketOf(query.get("market")));
  const mp=marketOf(p.split(/[/-]/)[0]);
  if (!mp) return false;
  const supply=marketLevel(s,mp,"supplies");
  if (/^(ozon|wb|yandex)\/supplies$/.test(p) || p==="ozon/fbo-supply-summary" || p==="wb/fbw/drafts")
    return read && !!supply;
  if (p==="ozon/fbo-supply" && read) return !!supply;
  if (/^(ozon\/fbo-|wb\/fbw\/|yandex\/fby-)/.test(p)) return supply===2;
  if (p==="ozon/repricer") return !!marketLevel(s,mp,"repricer");
  if (p==="wb/china-source" || p==="wb/procurement-real") return level(s,"purchase")===3;
  if (/test|audit|sync|warehouse|history|read-ping/.test(p)) return s.admin && read;
  return !!marketLevel(s,mp,"sales") && (read || ((r==="procurement" || m===mp) && /assign|link-master-code/.test(p)));
}
