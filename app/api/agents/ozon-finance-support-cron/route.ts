import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "../../../../lib/supabase/admin";
import { POST as mapFinanceSkus } from "../ozon-finance-map/route";
import { GET as syncTransit } from "../ozon-finance-transit/route";
import { GET as syncCrossdock } from "../ozon-finance-crossdock/route";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

async function executeSchedulerGet(request:NextRequest) {
  const secret=process.env.CRON_SECRET;
  if(!secret||request.headers.get("authorization")!=="Bearer "+secret)
    return NextResponse.json({ok:false,error:"Unauthorized"},{status:401});
  const db=createAdminClient();
  const localToday=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  const dateFrom=new Date(Date.parse(localToday+"T00:00:00Z")-35*86400000)
    .toISOString().slice(0,10);
  const results:Record<string,unknown>={};
  const names=["mapping","transit","crossdock"];
  const step=request.headers.get("X-Panda-Scheduler-Attempt")?request.headers.get("X-Panda-Scheduler-Component"):null;
  const separate=!!step&&names.includes(step);
  const completed=new Set(separate?(request.headers.get("X-Panda-Scheduler-Completed")??"").split(",").filter(n=>names.includes(n)):[]);
  if(separate)for(const name of names)if(name!==step)results[name]=completed.has(name)?
    {ok:true,status:"fresh",cached_by_scheduler:true}:{ok:true,status:"pending",...(name==="mapping"?{more:true}:{})};

  try {
    if(!separate||step==="mapping"){
    const {data,error}=await db.from("ozon_finance_sync_days")
      .select("day").eq("account_key","main")
      .gte("day",dateFrom).lt("day",localToday).order("day",{ascending:false}).limit(35);
    if(error)throw error;
    for(const d of data??[]) {
      const {data:skus,error:unmappedError}=await db.rpc("ozon_finance_unmapped_skus",{
        p_day:d.day,p_limit:1,p_account:"main"
      });
      if(unmappedError){results.mapping={ok:false,error:unmappedError.message};break;}
      if(!skus?.length)continue;
      const routeRequest=new NextRequest(new URL("/api/agents/ozon-finance-map",request.url),{
        method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
        body:JSON.stringify({day:d.day})
      });
      const response=await mapFinanceSkus(routeRequest);
      results.mapping={day:d.day,status:response.status,...await response.json(),...(separate?{more:true}:{})};
      break;
    }
    if(!results.mapping)results.mapping={ok:true,status:"no_missing_skus"};
    }
    // Each provider works independently, so a temporary HTTP 429 from
    // Performance must not starve stock or crossdock updates.
    for(const [name,handler] of [
      ["transit",syncTransit],
      ["crossdock",syncCrossdock],
    ] as const) {
      if(separate&&name!==step)continue;
      try {
        const res=await handler(request);
        results[name]={http_status:res.status,...await res.json()};
      }catch(error){
        const message=error instanceof Error?error.message:"Unknown";
        results[name]={ok:false,error:message.slice(0,280)};
        console.warn("Ozon financier supporting sync:",name,message.slice(0,250));
      }
    }
    return NextResponse.json({ok:true,source:"independent_apis",
      storage:"Supabase",results,...(separate?{performed_component:step}:{})},{headers:{"Cache-Control":"no-store"}});
  }catch(error) {
    const message=error instanceof Error?error.message:"Unexpected failure";
    return NextResponse.json({ok:false,error:message.slice(0,310)},{status:503});
  }
}

// Persist a terminal receipt before returning a scheduled v8 response.
export async function GET(request:NextRequest) {
 if(request.headers.get("X-Panda-Scheduler-Engine")==="8" && request.headers.get("X-Panda-Scheduler-Route")==="/api/agents/ozon-finance-support-cron" && !!process.env.CRON_SECRET && request.headers.get("authorization")==="Bearer "+process.env.CRON_SECRET){
  const {withSchedulerV8Receipt}=await import("@/lib/server/scheduler-v8-receipt");
  return withSchedulerV8Receipt("/api/agents/ozon-finance-support-cron",request,()=>executeSchedulerGet(request));
 }
 return executeSchedulerGet(request);
}
