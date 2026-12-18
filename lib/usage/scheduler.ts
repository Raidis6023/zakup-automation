import { readFile } from "node:fs/promises";
import { createAdminClient } from "@/lib/supabase/admin";
import { STAGES } from "@/infra/scheduler/status.mjs";

// The journal is an overwrite-only snapshot. Keep the maximum attempt counter for
// a single scheduled day and stage, never one operation per observation.
export async function sampleScheduler() {
  try {
    const db=createAdminClient();
    const enabled=await db.rpc("panda_usage_status");
    const path=process.env.PANDA_SCHEDULER_STATUS_FILE;
    if(!enabled.data||!path)return;
    const report=JSON.parse(await readFile(path,"utf8"));
    if(!/^\d{4}-\d\d-\d\d$/.test(report?.day))return;
    const steps=STAGES.flatMap(([market,route],step)=>{
      const row=report.stages?.[route];
      if(!row||!Number.isSafeInteger(row.attempts)||row.attempts<1||!Number.isFinite(Date.parse(row.updatedAt))||
        !["running","waiting","failed","complete"].includes(row.state))return [];
      return [{day:report.day,at:row.updatedAt,market,step,state:row.state,attempts:row.attempts}];
    });
    if(steps.length)await db.rpc("panda_usage_jobs",{p_steps:steps});
  }catch{ /* Missing or unparseable evidence is shown as unavailable. */ }
}
