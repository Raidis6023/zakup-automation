import {seedOzonAdvertising} from "@/lib/server/ozon-advertising-plan";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
async function executeSchedulerGet(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== "Bearer " + secret)
    return json({ ok: false, error: "Unauthorized" }, 401);
  try {
    // Krasnoyarsk has a stable UTC+07:00 offset; include only COMPLETED
    // calendar days. The window is checked locally. Only yesterday and holes are requested.
    const krasnoyarskToday = new Date(Date.now() + 7 * 3_600_000)
      .toISOString().slice(0, 10);
    const db = createAdminClient();
    const { data, error } = await db.rpc("ozon_finance_schedule_window", {
      p_local_date: krasnoyarskToday,
      p_window_days: 28,
      p_recent_refresh_days: 1,
    });
    if (error) throw new Error("Failed to plan 28 days: " + error.message);

    const schedulerV8=request.headers.get("X-Panda-Scheduler-Engine")==="8"&&Boolean(request.headers.get("X-Panda-Scheduler-Attempt"));
    if(schedulerV8)return json({ok:true,seller:data,refresh_days:1,period_days:28,advertising_separate:true});
    const newDays=await seedOzonAdvertising(krasnoyarskToday,db);
    const newAdvertisingJob=newDays.length>0;
    return json({ok:true,timezone:"Asia/Krasnoyarsk",scheduled_local_time:"04:15",
      cache:"supabase",refresh_days:1,period_days:28,
      seller:data,advertising_job_created:newAdvertisingJob,advertising_new_days:newDays,
      advertising_progress:"independent; no double deduction of Seller PPC"});
  } catch(error) {
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error("Finance rolling cache planner error", message);
    return json({ok:false,error:message.slice(0,360)},503);
  }
}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/ozon-finance-plan" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/ozon-finance-plan",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
