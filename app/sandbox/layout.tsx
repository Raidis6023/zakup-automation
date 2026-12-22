import type { ReactNode } from "react";
import WorkspaceShell from "../WorkspaceShell";
import WorkspaceFileDrop from "../ui/WorkspaceFileDrop";
import { requireSandboxAdmin } from "@/lib/sandbox/access";
import { SandboxSession } from "./session";
import { profileNames } from "@/lib/sandbox/profiles";
import TestAlerts from "./TestAlerts";

export default async function SandboxLayout({children}:{children:ReactNode}) {
  const {userId,db}=await requireSandboxAdmin();
  const {data}=await db.from("app_user_access").select("user_id")
    .eq("is_blocked",false).in("admin_level",["admin","senior_admin"]).neq("user_id",userId);
  const ids=(data??[]).map(row=>String(row.user_id));
  const names=await profileNames(db,ids);
  const admins=ids.map(value=>({value,label:names.get(value)||"Администратор "+value.slice(0,8)}));
  return <SandboxSession key={userId} alerts={<TestAlerts admins={admins}/>}>
    <WorkspaceShell module>
      {children}
      <WorkspaceFileDrop />
    </WorkspaceShell>
  </SandboxSession>;
}
