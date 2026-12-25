import type { Instrumentation } from "next";
import { usageDirectory } from "./lib/usage/directory";

export async function register() {
  if(process.env.NEXT_RUNTIME==="nodejs" && process.env.NODE_ENV==="production" && process.env.PANDA_SCHEDULER_STATUS_FILE){
    const refresh=()=>void import("./lib/procurement/refresh").then(m=>m.refreshDemand()).catch(()=>console.warn("Demand refresh failed"));
    setInterval(refresh,60000).unref();
  }
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production" ||
      process.env.PANDA_USAGE_DISABLED === "1" ||
      (!process.env.PANDA_SCHEDULER_STATUS_FILE && !usageDirectory())) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const base = usageDirectory();
    if (base) {
      try { (await import("./lib/api-usage/http")).install(base); }
      catch { console.warn("HTTP statistics unavailable"); }
    }
  }
  const sample = () => void import("./lib/usage/scheduler").then(m => m.sampleScheduler()).catch(() => {});
  setInterval(sample, 300000).unref();
}
export const onRequestError:Instrumentation.onRequestError=async(error,request,context)=>{
  if(process.env.NEXT_RUNTIME!=="nodejs")return;
  try{const {recordTechnicalError}=await import("./lib/server/system-diagnostics");await recordTechnicalError(context.routePath,request.method,{error:error instanceof Error?error.message:"Unexpected error"},500,"server",error)}catch{}
};
