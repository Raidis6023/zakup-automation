import { canonicalWorkspacePath } from "../../app/ui/workspace-breadcrumb-routes";
export const roles = {
  analyst: "Аналитик", procurement: "Менеджер по логистике", ved: "Менеджер ВЭД",
  category_manager: "Категорийный менеджер", manager: "Руководитель", marketing: "Маркетинг",
} as const;
export const roleCaption=(label?:string|null)=>label==="Закуп"?roles.procurement:label==="ВЭД"?roles.ved:label;
export type Role = keyof typeof roles;
export type Market = "ozon" | "wildberries" | "yandex_market";
export type Scope = { role: Role | null; market: Market | null; admin: boolean };
export const emptyScope: Scope = { role:null, market:null, admin:false };
export function marketOf(value: unknown): Market | null {
  switch(value) {
    case "ozon": return "ozon";
    case "wb": case "wildberries": return "wildberries";
    case "ym": case "yandex": case "yandex_market": case "yandex-market": return "yandex_market";
    default: return null;
  }
}
export function scopeFor(row: { system_role?:string; category_marketplace?:string; admin_level?:string; is_blocked?:boolean } | null): Scope {
  if (!row || row.is_blocked !== false) return emptyScope;
  const role = Object.hasOwn(roles,row.system_role ?? "") ? row.system_role as Role : null;
  return { role, market: role==="category_manager" ? marketOf(row.category_marketplace) : null,
    admin: row.admin_level==="admin" || row.admin_level==="senior_admin" };
}
export function homeWidgets(scope:Scope) {
  if (scope.role==="manager" || scope.role==="analyst") return ["all","ozon","wildberries","yandex-market"] as const;
  if (scope.market) return [scope.market==="yandex_market" ? "yandex-market" as const : scope.market];
  return [];
}
export function finance(scope:Scope, market:unknown, write=false) {
  const value=marketOf(market);
  return !!value && (scope.market===value || (!write && (scope.role==="analyst"||scope.role==="manager")));
}
const within=(path:string,base:string)=>path===base || path.startsWith(base+"/");
export function pageAllowed(s:Scope, path:string, query?:URLSearchParams):boolean {
  path=canonicalWorkspacePath(path);
  const {role:r,market:m}=s;
  const analyst=r==="analyst", head=r==="manager", logistics=r==="procurement", ved=r==="ved";
  if (within(path,"/admin") || within(path,"/sandbox")) return s.admin;
  if (path==="/" || ["/login","/set-password","/request-access","/auth","/settings","/profile","/tasks","/messenger"].some(x=>within(path,x))) return true;
  if (path==="/sku-list") return !!r && (r!=="category_manager" || !!m);
  if (within(path,"/manager")) return head;
  if (within(path,"/zakup")) return analyst || (!!m && !/^\/zakup\/order$/.test(path)) || (head && path==="/zakup");
  if (within(path,"/ved") || within(path,"/ved-orders")) {
    if(analyst || head || ved) return true;
    if(m) return !within(path,"/ved/commercial-offers");
    return logistics && (path==="/ved" || within(path,"/ved/orders") || within(path,"/ved-orders") || path==="/ved/documents");
  }
  if (within(path,"/analytics") || within(path,"/unit-economics")) return analyst || head || !!m;
  if (path==="/finance/keywords") return analyst || (!!m && marketOf(query?.get("market"))===m);
  if (["/stocks","/stock-import","/logistics-import","/responsible-storage-import"].includes(path)) return analyst;
  const [,market,section] = path.split("/");
  const mp=marketOf(market);
  if (!mp) return false;
  if (analyst) return section==="financier";
  if (head || logistics) return !section || section==="sales" || section==="supplies" || (logistics && section==="fbw-supplies");
  return m===mp && section!=="fbw-supplies";
}

// Only browser traffic reaches this policy. Machine endpoints still authenticate their own credentials.
export function apiAllowed(s:Scope,path:string,method:string,query:URLSearchParams):boolean {
  const read=method==="GET" || method==="HEAD";
  const { role:r, market:m }=s;
  const analyst=r==="analyst", head=r==="manager", logistics=r==="procurement", ved=r==="ved";
  const p=path.slice(5);
  if (p.startsWith("admin/")) return s.admin;
  if (/^(home\/|registration\/|usage$|cbr-rates$)/.test(p)) return true;
  if (p.startsWith("sku-list/")) return pageAllowed(s,"/sku-list") && (!m || !p.endsWith("new-products"));
  if (p==="manager/catalog") return head && read;
  if (p.startsWith("ved-orders/")) {
    if ((/\/(handoff|add-items|preparation|preparation-block|moq-review|terms|import-excel)$/.test(p)||p.includes("/excel-photo/")) && !read) return analyst;
    return ved || (analyst && p==="ved-orders/create") || (read && pageAllowed(s,"/ved/orders"));
  }
  if (p==="ved-documents") return pageAllowed(s,"/ved/documents"); // upload and every operation checked in the handler
  if (p.startsWith("ved-")) {
    if(p.startsWith("ved-commercial-offers")) return ved || (read && (analyst||head));
    if(p.startsWith("ved-offer-calculations")) return ved || ((analyst||head||!!m) && (read||p.endsWith("/export")));
    return ved || ((analyst||head||!!m) && (read||p.endsWith("/export")));
  }
  if (p.startsWith("unit-economics")) {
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
  if (p==="china-transport" || p==="china-order-preview" || /^(china\/|logistics-import|stock-import|responsible-storage)/.test(p)) return analyst;
  if (p.startsWith("agents/")) {
    if (p.startsWith("agents/finance-")) return read && !head && finance(s,query.get("market"));
    if (p==="agents/enot-finance" || p==="agents/yandex-program-history") return m==="ozon";
    const match=/^agents\/(ozon|wb|yandex)-finance(.*)$/.exec(p);
    if(!match) return s.admin && p==="agents/ozon-performance-check";
    if (head && (match[2]||query.has("mode")||query.has("compact"))) return false;
    return finance(s,match[1],!read);
  }
  if (p==="marketplace-heatmap" || p==="marketplace-cover-tests") return !!m && marketOf(query.get("market"))===m;
  if (/^(ozon|wb|yandex)\/supplies$/.test(p) || p==="ozon/fbo-supply-summary" || p==="wb/fbw/drafts")
    return read && (logistics || head || m===marketOf(p.split("/")[0]));
  if (p==="ozon/fbo-supply" && read) return logistics || head || m==="ozon";
  if (/^(ozon\/fbo-|wb\/fbw\/|yandex\/fby-)/.test(p)) return logistics;
  const mp=marketOf(p.split(/[/-]/)[0]);
  if (!mp) return false;
  if (p==="ozon/repricer") return m==="ozon";
  if (p==="wb/china-source" || p==="wb/procurement-real") return analyst;
  if (/test|audit|sync|warehouse|history|read-ping/.test(p)) return s.admin && read;
  return (read && (head || logistics || mp===m)) || ((logistics || m===mp) && /assign|link-master-code/.test(p));
}
