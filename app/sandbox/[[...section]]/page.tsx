import { Suspense } from "react";
import { requireSandboxAdmin } from "@/lib/sandbox/access";
import PreviewScreen from "../PreviewScreen";

export default async function SandboxPage(){
  await requireSandboxAdmin();
  return <Suspense fallback={<p role="status">Загрузка песочницы…</p>}><PreviewScreen /></Suspense>;
}
