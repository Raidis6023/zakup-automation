import {createAdminClient} from "@/lib/supabase/admin";
import {marketCards} from "@/lib/notifications/marketplaces";
import {orders,buying} from "@/lib/notifications/business";
import {dispatch} from "@/lib/notifications/push";
import {publish} from "@/lib/notifications/publish";
import type {Kind} from "@/lib/notifications/model";
import type {Market} from "@/lib/workspace/policy";

export async function POST(request:Request){
 const secret=process.env.CRON_SECRET?.trim();
 if(!secret||request.headers.get("authorization")!=="Bearer "+secret)return new Response(null,{status:401});
 const db=createAdminClient();
 const jobs={
  deadlines:async()=>{await db.rpc("panda_notice_tick").throwOnError()},
  markets:async()=>publish(db,(await marketCards()).map(n=>({market:n.marketplace as Market,kind:n.kind as Kind,
   title:n.title,body:n.description,token:n.id,href:n.href,rev:n.revision,critical:n.kind==="failure"}))),
  orders:()=>orders(db),
  purchase:async()=>{if(new Date().getUTCMinutes()%15===0)await buying(db)}
 };
 const failures:string[]=[];
 await Promise.all(Object.entries(jobs).map(async([name,job])=>{
  try{await job()}catch{failures.push(name)}
 }));
 try{await dispatch(db)}catch{failures.push("push")}
 if(failures.length)console.error("Notification jobs failed",failures);
 return Response.json({ok:!failures.length},{status:failures.length?503:200});
}
