// For simulating navigation only. Never grants permissions to a working route.
import { canonicalWorkspacePath } from "../ui/workspace-breadcrumb-routes";
import { MARKETPLACES } from "../ui/marketplace-navigation";

export const previewRoles = [
  {value:"all", label:"Все права"},
  {value:"analyst", label:"Аналитик"},
  {value:"logistics", label:"Менеджер по логистике"},
  {value:"ved", label:"Менеджер ВЭД"},
  {value:"ozon", label:"КМ · Ozon"},
  {value:"wildberries", label:"КМ · Wildberries"},
  {value:"yandex-market", label:"КМ · Яндекс Маркет"},
  {value:"manager", label:"Руководитель"},
];

export const labRoute = (path: string) => path === "/sandbox" || path.startsWith("/sandbox/");
export const previewHref = (path: string) => path === "/" ? "/sandbox" : "/sandbox" + path;

export function marketplaceTool(href: string) {
  const [, slug, section, extra] = canonicalWorkspacePath(href).split("/");
  const market = MARKETPLACES.find(m => m.slug === slug);
  if (!market || extra !== undefined || (section !== "heatmap" && section !== "repricer")) return null;
  return { market, section };
}

export function visibleInPreview(role: string, href: string) {
  const path = canonicalWorkspacePath(href);
  if (role === "all" || ["/", "/sku-list", "/tasks", "/messenger"].includes(path)) return true;
  if (path.startsWith("/ved/")) {
    if (role === "logistics") return ["/ved/documents","/ved/orders"].includes(path);
    return path !== "/ved/commercial-offers" || ["analyst","manager","ved"].includes(role);
  }
  if (role === "ved") return false;
  if (path === "/manager") return role === "manager";
  if (path.startsWith("/zakup")) return role !== "logistics" && (role !== "manager" || path === "/zakup");
  if (path.startsWith("/analytics")) return role !== "logistics";
  const [, market, section] = path.split("/");
  if (role === "analyst") return section === "financier";
  if (role === "logistics" || role === "manager") return section === "sales" || section === "supplies" || (role === "logistics" && section === "fbw-supplies");
  if (section === "fbw-supplies") return false;
  return role === market;
}
