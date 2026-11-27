import {NextRequest,NextResponse} from "next/server";
import {STAGES} from "@/infra/scheduler/status.mjs";
import {recordFacts,recover} from "@/lib/server/system-diagnostics";
export const runtime="nodejs";
const categories=["CURSOR_EXPIRED","AUTH","RATE_LIMIT","EMPTY_RESPONSE","BUSY","TLS","NETWORK","DATABASE","UNCONFIRMED"];
const providerPaths=["/v1/analytics/stocks","/v1/finance/accrual/by-day","/v3/supply-order/get","/v1/supply-order/bundle","/api/client/token","/adv/v3/fullstats","/v3/product/info/list"];
export async function POST(request:NextRequest){
  const secret=process.env.CRON_SECRET?.trim();
  if(!secret||request.headers.get("authorization")!=="Bearer "+secret)return NextResponse.json({ok:false},{status:401});
  const body=await request.json().catch(()=>null);
  if(!body||!STAGES.some(row=>row[1]===body.route)||!["failed","waiting","complete"].includes(body.state)||!categories.includes(body.category)||!Number.isInteger(body.httpStatus)||body.httpStatus<100||body.httpStatus>599)return NextResponse.json({ok:false},{status:400});
  if(body.state==="complete")await recover(body.route);
  else await recordFacts(body.route,"GET",{category:body.category,providerStatus:Number.isInteger(body.providerStatus)&&body.providerStatus>=100&&body.providerStatus<=599?body.providerStatus:null,providerPath:providerPaths.includes(body.providerPath)?body.providerPath:null},body.httpStatus,"scheduler",typeof body.targetDay==="string"?body.targetDay:undefined,typeof body.retryAt==="string"?body.retryAt:undefined);
  return NextResponse.json({ok:true});
}
