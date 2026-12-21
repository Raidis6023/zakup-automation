import { canonicalWorkspacePath } from "../../app/ui/workspace-breadcrumb-routes";
import type { Market } from "./catalog";

export const pages: Record<string,string> = {
  "/":"home.summary","/sku-list":"sku.list","/manager":"manager.summary","/zakup":"proc.demand",
  "/zakup/order":"proc.draft","/zakup/reference":"proc.reference","/stocks":"stock.view",
  "/stock-import":"stock.import","/responsible-storage-import":"stock.import","/logistics-import":"proc.packaging",
  "/ved/orders":"ved.accept","/ved/commercial-offers":"ved.offer","/ved/registry":"ved.registry","/ved/registry/calculator":"ved.cost",
  "/unit-economics":"unit.scenario","/unit-economics/commissions":"unit.tariffs","/unit-economics/logistics":"unit.tariffs",
  "/finance/keywords":"mp.keywords",
  "/ved/documents":"ved.docs","/ved/references":"ved.reference","/analytics":"unit.scenario","/analytics/new-products":"unit.scenario",
  "/analytics/reference":"unit.tariffs","/tasks":"task.manage","/admin/tasks":"task.manage",
  "/profile":"settings.profile","/settings":"settings.appearance","/settings/notifications":"settings.profile",
  "/settings/chat-background":"settings.appearance","/admin":"admin.overview","/admin/api":"admin.connections",
  "/admin/users":"admin.access","/admin/scheduler":"admin.scheduler","/admin/scheduler/sales-history":"admin.history",
  "/admin/logs":"admin.logs","/admin/usage":"admin.usage",
};
export function routeTool(raw: string): { id:string; market:Market; admin:boolean } | null {
  const path = canonicalWorkspacePath(raw);
  const admin = path.startsWith("/admin/") || path === "/admin";
  if (pages[path]) return { id:pages[path],market:"",admin };
  if (/^\/(ved\/orders|zakup\/order)\/[^/]+$/.test(path)) return { id:path.startsWith("/ved/orders")?"ved.order":"proc.handoff",market:"",admin };
  const m = /^\/(ozon|wildberries|yandex-market)\/(sales|heatmap|financier|supplies|fbw-supplies|repricer|ab-test)(?:\/settings)?$/.exec(path);
  if (!m) return null; // No message, profile or object identifiers in events.
  const market = m[1].replace("-","_") as Market;
  const id = m[2]==="repricer" ? (market==="ozon"?"ozon.price_check":"mp.repricer_interest")
    : m[2]==="supplies"||m[2]==="fbw-supplies" ? (market==="ozon"?"ozon.fbo":market==="wildberries"?"wb.fbw":"ym.fby")
    : m[2]==="financier" ? "mp.finance" : m[2]==="ab-test" ? "mp.cover_test" : "mp."+m[2];
  return { id,market,admin };
}
