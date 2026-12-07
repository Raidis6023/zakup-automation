import { reserveSellerSlot,noteSellerLimit,observeSellerQuota,OzonRateLimited } from "@/lib/server/ozon-seller-limits";
import { exclusiveOperation } from "@/lib/server/operation-guard";
import { getOzonCredentials } from "../../../../lib/integrations/secrets";
import {NextRequest,NextResponse} from "next/server";
import {createAdminClient} from "../../../../lib/supabase/admin";
export const dynamic="force-dynamic";export const runtime="nodejs";export const maxDuration=180;
const result=(value:object,status=200)=>NextResponse.json(value,{status});
type SupplyList={order_ids?:Array<string|number>;last_id?:string};
type Supply={supply_id?:string|number;state?:string;is_crossdock?:boolean;
 bundle_id?:string;storage_warehouse?:{name?:string;warehouse_id?:string|number}};
type Order={order_id?:string|number;state?:string;supplies?:Supply[]};
type BundleItem={sku?:string|number;quantity?:number};
type Checkpoint={v:2;page:number;cursor:string;ids:string[];next:string;supplies?:Array<{id:string;bundle:string;warehouse:string|null}>;done:string[];active?:{id:string;cursor:string;pages:number;quantities:Array<[string,number]>;complete:boolean}};
const CHECKPOINT="PANDA_CROSSDOCK_V2:";
function checkpointFrom(raw:unknown,page:number,cursor:string):Checkpoint|null{
 if(typeof raw!=="string"||!raw.startsWith(CHECKPOINT))return null;
 const x=JSON.parse(raw.slice(CHECKPOINT.length)) as Checkpoint;
 if(x.v!==2||x.page!==page||x.cursor!==cursor||!Array.isArray(x.ids)||x.ids.length>20||
  !Array.isArray(x.done)||typeof x.next!=="string"||x.done.length>2000)
  throw new Error("Invalid crossdock checkpoint; refusing to discard saved progress");
 if(x.supplies&&(!Array.isArray(x.supplies)||x.supplies.length>2000||
  x.supplies.some(y=>typeof y.id!=="string"||typeof y.bundle!=="string")||
  x.done.some(id=>!x.supplies!.some(y=>y.id===id))))throw new Error("Invalid crossdock supplies checkpoint");
 if(x.active&&(!x.supplies?.some(y=>y.id===x.active!.id)||x.done.includes(x.active.id)||
  !Number.isInteger(x.active.pages)||x.active.pages<0||x.active.pages>100||
  typeof x.active.cursor!=="string"||typeof x.active.complete!=="boolean"||
  !Array.isArray(x.active.quantities)||x.active.quantities.length>10000||
  x.active.quantities.some(pair=>!Array.isArray(pair)||typeof pair[0]!=="string"||!Number.isSafeInteger(pair[1])||pair[1]<0)))
  throw new Error("Invalid crossdock bundle checkpoint");
 return x;
}
async function ozon<T>(path:string,body:unknown,client:string,key:string):Promise<T>{
 await reserveSellerSlot(path);
 const response=await fetch("https://api-seller.ozon.ru"+path,{
  method:"POST",cache:"no-store",
  headers:{"Client-Id":client,"Api-Key":key,"Content-Type":"application/json"},
  body:JSON.stringify(body),signal:AbortSignal.timeout(24000)
 });
 if(response.status===429)throw noteSellerLimit(path,response);
 observeSellerQuota(path,response);
 if(!response.ok)throw new Error(path+" HTTP "+response.status+": "+(await response.text()).slice(0,220));
 return await response.json() as T;
}
async function execute(request:NextRequest){
 const secret=process.env.CRON_SECRET;
 if(!secret||request.headers.get("authorization")!=="Bearer "+secret)
  return result({ok:false,error:"Unauthorized"},401);
 const {sellerClientId:client,sellerApiKey:key}=await getOzonCredentials();
 if(!client||!key)return result({ok:false,error:"Ozon Seller API не настроен в разделе «Администрирование → API»"},503);
 const db=createAdminClient();
 const {data:current,error:curError}=await db.from("ozon_finance_crossdock_current")
  .select("published_at").eq("account_key","main").maybeSingle();
 if(curError)return result({ok:false,error:curError.message},503);
 if(current && Date.now()-Date.parse(current.published_at)<3*3600000)
  return result({ok:true,state:"fresh",as_of:current.published_at});
 let {data:run,error:runError}=await db.from("ozon_finance_crossdock_runs")
  .select("run_id,status,last_id,pages,last_error").in("status",["running","failed"])
  .order("started_at",{ascending:false}).limit(1).maybeSingle();
 if(runError)return result({ok:false,error:runError.message},503);
 if(!run){
  const x=await db.from("ozon_finance_crossdock_runs").insert({status:"running"})
   .select("run_id,status,last_id,pages,last_error").single();
  if(x.error||!x.data)return result({ok:false,error:x.error?.message??"Cannot create run"},503);
  run=x.data;
 }
 const scheduled=!!request.headers.get("X-Panda-Scheduler-Attempt");
 // Keep the checkpoint in the existing unpublished run; no migration or
 // reset of verified stock snapshots is required. A manual continuation of
 // an existing checkpoint uses the same path to preserve its progress.
 if(scheduled||String(run.last_error??"").startsWith(CHECKPOINT)){
  const started=Date.now(),runId=run.run_id,basePage=Number(run.pages??0),cursor=String(run.last_id??"");
  let cp:Checkpoint|null=null;
  const save=async()=>{
   if(!cp)throw new Error("No crossdock checkpoint");
   const put=await db.from("ozon_finance_crossdock_runs").update({
    status:"running",last_error:CHECKPOINT+JSON.stringify(cp),updated_at:new Date().toISOString()
   }).eq("run_id",runId);
   if(put.error)throw put.error;
  };
  const pending=()=>result({ok:true,status:"running",pages:basePage,bundle_pages:cp?.active?.pages??0,processed:cp?.done.length??0,total:cp?.supplies?.length??0,rows_saved:cp?.active?.quantities.length??0});
  try{
   cp=checkpointFrom(run.last_error,basePage,cursor);
   if(!cp){
    const list=await ozon<SupplyList>("/v3/supply-order/list",{filter:{states:["IN_TRANSIT","ACCEPTED_AT_SUPPLY_WAREHOUSE"]},
     last_id:cursor,limit:20,sort_by:"ORDER_STATE_UPDATED_AT",sort_dir:"DESC"},client,key);
    if(!Array.isArray(list.order_ids))throw new Error("Unexpected supply-order/list shape");
    const ids=list.order_ids.map(String),next=String(list.last_id??"");
    if(ids.length&&next&&next===cursor)throw new Error("Supply order cursor did not advance");
    cp={v:2,page:basePage,cursor,ids,next,done:[]};await save();
   }
   if(!cp.supplies){
    const details=cp.ids.length?await ozon<{orders?:Order[]}>("/v3/supply-order/get",{order_ids:cp.ids},client,key):{orders:[]};
    if(!Array.isArray(details.orders)||details.orders.length!==cp.ids.length)
     throw new Error("Supply-order/get returned incomplete list, not publishing");
    if(details.orders.every(o=>o.order_id!=null)&&new Set(details.orders.map(o=>String(o.order_id))).size!==cp.ids.length)
     throw new Error("Supply-order/get returned duplicate orders");
    if(details.orders.some(o=>o.order_id!=null&&!cp!.ids.includes(String(o.order_id))))
     throw new Error("Supply-order/get returned unexpected order");
    const supplies=new Map<string,{id:string;bundle:string;warehouse:string|null}>();
    for(const order of details.orders)for(const supply of order.supplies??[]){
     if(!supply.is_crossdock||!["IN_TRANSIT","ACCEPTED_AT_SUPPLY_WAREHOUSE"].includes(String(supply.state??"").replace(/^ORDER_STATE_/,"")))continue;
     const id=String(supply.supply_id??""),bundle=String(supply.bundle_id??"");
     if(!id||!bundle)throw new Error("Crossdock supply has no supply_id or bundle_id");
     const item={id,bundle,warehouse:supply.storage_warehouse?.name??null};
     const old=supplies.get(id);
     if(old&&(old.bundle!==bundle||old.warehouse!==item.warehouse))throw new Error("Conflicting crossdock supply details");
     supplies.set(id,item);
    }
    if(supplies.size>2000)throw new Error("Too many supplies in a single order page");
    cp.supplies=[...supplies.values()];await save();
   }
   for(const supply of cp.supplies){
    if(cp.done.includes(supply.id))continue;
    if(Date.now()-started>=110000)return pending();
    if(!cp.active){cp.active={id:supply.id,cursor:"",pages:0,quantities:[],complete:false};await save();}
    const active=cp.active;
    if(active.id!==supply.id)throw new Error("Crossdock bundle checkpoint does not match supply");
    while(!active.complete){
     if(Date.now()-started>=110000)return pending();
     if(active.pages>=100)throw new Error("Bundle exceeded 100 pages");
     const bundle=await ozon<{items?:BundleItem[];has_next?:boolean;last_id?:string}>("/v1/supply-order/bundle",{
      bundle_ids:[supply.bundle],last_id:active.cursor,limit:100},client,key);
     if(!Array.isArray(bundle.items)||typeof bundle.has_next!=="boolean")throw new Error("Invalid crossdock bundle format");
     const sums=new Map(active.quantities);
     for(const item of bundle.items){
      const sku=String(item.sku??""),quantity=Number(item.quantity??0),sum=(sums.get(sku)??0)+quantity;
      if(!sku||!Number.isSafeInteger(quantity)||quantity<0||!Number.isSafeInteger(sum))throw new Error("Invalid SKU/quantity in crossdock bundle");
      sums.set(sku,sum);
     }
     if(sums.size>10000)throw new Error("Bundle exceeded checkpoint capacity");
     const next=String(bundle.last_id??"");
     if(bundle.has_next&&(!next||next===active.cursor))throw new Error("Crossdock bundle pagination cursor did not advance");
     active.quantities=[...sums];active.cursor=next;active.pages++;active.complete=!bundle.has_next;
     await save();
    }
    const rows=active.quantities.map(([sku,quantity])=>({run_id:runId,supply_id:supply.id,sku,quantity,destination_warehouse:supply.warehouse}));
    for(let i=0;i<rows.length;i+=200){
     const put=await db.from("ozon_finance_crossdock_items").upsert(rows.slice(i,i+200),{onConflict:"run_id,supply_id,sku"});
     if(put.error)throw put.error;
    }
    cp.done.push(supply.id);delete cp.active;await save();
   }
   const complete=!cp.ids.length||!cp.next;
   // A pointer is published only after the entire scan is verified. Leave
   // the final page checkpoint intact until that write succeeds.
   if(complete){
    const published=await db.from("ozon_finance_crossdock_current").upsert({
     account_key:"main",run_id:runId,published_at:new Date().toISOString()},{onConflict:"account_key"});
    if(published.error)throw published.error;
   }
   const put=await db.from("ozon_finance_crossdock_runs").update({
    status:complete?"complete":"running",last_id:cp.next,pages:basePage+1,
    updated_at:new Date().toISOString(),completed_at:complete?new Date().toISOString():null,last_error:null
   }).eq("run_id",runId);
   if(put.error)throw put.error;
   return result({ok:true,status:complete?"complete":"running",pages:basePage+1,processed:cp.done.length,total:cp.supplies.length});
  }catch(error){
   const msg=(error instanceof Error?error.message:String(error)).slice(0,310);
   // Do not overwrite or advance the durable checkpoint after a failure.
   if(!cp&&!String(run.last_error??"").startsWith(CHECKPOINT))
    await db.from("ozon_finance_crossdock_runs").update({status:"failed",last_error:msg,updated_at:new Date().toISOString()}).eq("run_id",runId);
   if(error instanceof OzonRateLimited)return result({ok:false,status:"waiting",diagnostic_code:"RATE_LIMIT",provider_path:error.path,provider_http_status:error.actual?429:null,retryAt:error.retryAt,error:msg,pages:basePage,bundle_pages:cp?.active?.pages??0,processed:cp?.done.length??0},429);
   return result({ok:false,status:"failed",error:msg,pages:basePage,bundle_pages:cp?.active?.pages??0,processed:cp?.done.length??0},502);
  }
 }
 try{
  // Include both states where the supply has left the seller's hands, but
  // has not completed receiving at the destination storage warehouse.
  const list=await ozon<SupplyList>("/v3/supply-order/list",{
    // v3 uses unprefixed order states; v2 had ORDER_STATE_ prefixes.
    // Verify response shape before publishing any stock snapshot.
    filter:{states:["IN_TRANSIT","ACCEPTED_AT_SUPPLY_WAREHOUSE"]},
    last_id:run.last_id||"",limit:20,sort_by:"ORDER_STATE_UPDATED_AT",sort_dir:"DESC"
  },client,key);
  if(!Array.isArray(list.order_ids))throw new Error("Unexpected supply-order/list shape");
  const ids=list.order_ids.map(String);
  const entries=new Map<string,{run_id:string;supply_id:string;sku:string;
    destination_warehouse:string|null;quantity:number}>();
  if(ids.length){
   const details=await ozon<{orders?:Order[]}>("/v3/supply-order/get",{
     order_ids:ids
   },client,key);
   if(!Array.isArray(details.orders))throw new Error("Unexpected supply-order/get response");
   if(details.orders.length!==ids.length)
     throw new Error("Supply-order/get returned incomplete list, not publishing");
   for(const order of details.orders){
    for(const supply of order.supplies??[]){
     if(!supply.is_crossdock || !supply.bundle_id)continue;
     const status=String(supply.state??"").replace(/^ORDER_STATE_/,"");
     if(!["IN_TRANSIT","ACCEPTED_AT_SUPPLY_WAREHOUSE"].includes(status))
       continue;
     const supplyId=String(supply.supply_id??"");
     if(!supplyId)throw new Error("Crossdock supply has no supply_id");
     let lastId="";
     for(let page=0;page<100;page++){
      const bundle=await ozon<{items?:Array<{sku?:string|number;quantity?:number}>;
        has_next?:boolean;last_id?:string}>("/v1/supply-order/bundle",{
          bundle_ids:[supply.bundle_id],last_id:lastId,limit:100
        },client,key);
      if(!Array.isArray(bundle.items)||typeof bundle.has_next!=="boolean")
       throw new Error("Invalid crossdock bundle format");
      for(const item of bundle.items){
       const sku=String(item.sku??""),quantity=Number(item.quantity??0);
       if(!sku||!Number.isSafeInteger(quantity)||quantity<0)
        throw new Error("Invalid SKU/quantity in crossdock bundle");
       const k=supplyId+"|"+sku;
       const prev=entries.get(k);
       entries.set(k,{run_id:run.run_id,supply_id:supplyId,sku,
        quantity:(prev?.quantity??0)+quantity,
        destination_warehouse:supply.storage_warehouse?.name??null});
      }
      if(!bundle.has_next)break;
      if(!bundle.last_id||bundle.last_id===lastId)
       throw new Error("Crossdock bundle pagination cursor did not advance");
      lastId=bundle.last_id;
      if(page===99)throw new Error("Bundle exceeded 100 pages");
     }
    }
   }
  }
  const rows=[...entries.values()];
  for(let i=0;i<rows.length;i+=200){
   const put=await db.from("ozon_finance_crossdock_items")
    .upsert(rows.slice(i,i+200),{onConflict:"run_id,supply_id,sku"});
   if(put.error)throw put.error;
  }
  const next=String(list.last_id??"");
  const complete=ids.length===0||!next;
  if(!complete&&next===run.last_id)throw new Error("Supply order cursor did not advance");
  const put=await db.from("ozon_finance_crossdock_runs").update({
    status:complete?"complete":"running",
    last_id:next,pages:run.pages+1,
    updated_at:new Date().toISOString(),completed_at:complete?new Date().toISOString():null,
    last_error:null
  }).eq("run_id",run.run_id);
  if(put.error)throw put.error;
  if(complete){
   const published=await db.from("ozon_finance_crossdock_current").upsert({
     account_key:"main",run_id:run.run_id,published_at:new Date().toISOString()
   },{onConflict:"account_key"});
   if(published.error)throw published.error;
  }
  return result({ok:true,status:complete?"complete":"running",
    processed_orders:ids.length,crossdock_skus:rows.length,pages:run.pages+1});
 }catch(error){
  const msg=(error instanceof Error?error.message:String(error)).slice(0,310);
  await db.from("ozon_finance_crossdock_runs").update({
    status:"failed",last_error:msg,updated_at:new Date().toISOString()
  }).eq("run_id",run.run_id);
  if(error instanceof OzonRateLimited)return result({ok:false,status:"waiting",error:msg,retryAt:error.retryAt},429);
  return result({ok:false,status:"failed",error:msg},502);
 }
}

export async function GET(request:NextRequest){
 if(!process.env.CRON_SECRET||request.headers.get("authorization")!=="Bearer "+process.env.CRON_SECRET)return result({ok:false,error:"Unauthorized"},401);
 return exclusiveOperation("ozon-crossdock",()=>execute(request),()=>result({ok:true,status:"running",code:"SYNC_BUSY"}));
}
