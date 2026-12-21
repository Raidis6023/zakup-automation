import type {createAdminClient} from "@/lib/supabase/admin";
import {automaticSettings} from "./product-classifier";
import {applyProductOverrides,type ProductOverrides} from "./product-overrides";
import {calculateWithSettings} from "./prospective-sync";
import type {PreliminaryModel,PreliminarySource} from "./prospective-engine";

type Db=ReturnType<typeof createAdminClient>;
type Settings=Record<string,unknown>;
const batchSize=20;
const markets=["ozon","ym","wb"] as const;
export function hasCategory(data:Settings){
 return !!(data.categoryId||data.categoryPath||data.categoryType||data.categoryGroup||
  data.categoryCommissionRate!=null||data.ozonCommissionRates||data.ozonInsuranceFactors||data.insuranceFactor!=null);
}

// Page by stable product ID, not the 150 most recent rows shown by the table.
// Recompute only the affected schemes from the stored VED inputs, without replaying an offer.
export async function readSchemes(db:Db,after:string|null,filter:{productId?:string;versionId?:string;type?:string}={}){
 const {productId,versionId,type}=filter;
 let query=db.from("unit_ved_products")
  .select("id,article,name,full_name,attributes,overrides,edit_revision,source_type,source_version_id,input_data,result_data");
 if(productId)query=query.eq("id",productId);
 if(versionId&&type)query=query.eq("source_version_id",versionId).eq("source_type",type);
 if(after)query=query.gt("id",after);
 const {data:products,error}=await query.order("id").limit(batchSize);
 if(error)throw error;
 const ids=(products||[]).map(p=>p.id);
 if(!ids.length)return null;
 const [{data:settings,error:se},{data:calcs,error:ce}]=await Promise.all([
  db.from("unit_ved_settings").select("product_id,model,data,revision").in("product_id",ids),
  db.from("unit_ved_calculations").select("product_id,model,source_version_id,computed_at,missing,status").in("product_id",ids)
 ]);
 if(se||ce)throw se||ce;
 const saved=new Map((settings||[]).map(s=>[s.product_id+":"+s.model,s]));
 const results=new Map((calcs||[]).map(c=>[c.product_id+":"+c.model,c]));
 return {products:products||[],saved,results,next:ids.length===batchSize?ids[ids.length-1]:null};
}
type Page=NonNullable<Awaited<ReturnType<typeof readSchemes>>>;
type Product=Page["products"][number];
type MapValue<T>=T extends Map<string,infer Row>?Row:never;

export function storedSource(p:Product){
 return applyProductOverrides({article:p.article,name:p.name,input:p.input_data as PreliminarySource["input"],
  result:p.result_data as PreliminarySource["result"]},(p.overrides||{}) as ProductOverrides);
}

// Keep calculation, history and settings revisions consistent for both automatic passes.
export async function saveScheme(db:Db,p:Product,source:PreliminarySource,model:PreliminaryModel,
 calc:MapValue<Page["results"]>,prior:MapValue<Page["saved"]>|undefined,next:Settings,resume:boolean){
 const revision=Number(prior?.revision||1)+(resume?0:1);
 const result=calculateWithSettings(source,model,next);
 const now=new Date().toISOString();
 if(!resume){
  const update={revision,data:next,updated_at:now};
  const write=prior?db.from("unit_ved_settings").update(update).eq("product_id",p.id)
   .eq("model",model).eq("revision",prior.revision):
   db.from("unit_ved_settings").upsert({product_id:p.id,model,...update},{onConflict:"product_id,model",ignoreDuplicates:true});
  const {data:modified,error:writeError}=await write.select("revision");
  if(writeError)throw writeError;
  if(!modified?.length)return false;
 }
 const {error:historyError}=await db.from("unit_ved_history").upsert({
  product_id:p.id,source_type:p.source_type,source_version_id:p.source_version_id,model,
  settings_revision:Number(p.edit_revision||1)+revision-1,status:result.status,result_data:result
 },{onConflict:"product_id,model,source_type,source_version_id,settings_revision",ignoreDuplicates:true});
 if(historyError)throw historyError;
 const {error:calcError,data:updated}=await db.from("unit_ved_calculations")
  .update({result_data:result,status:result.status,missing:result.missing,computed_at:now})
  .eq("product_id",p.id).eq("model",model).eq("computed_at",calc.computed_at)
  .eq("source_version_id",p.source_version_id).select("model");
 if(calcError)throw calcError;
 return !!updated?.length;
}

export async function classifyExisting(db:Db,after:string|null,productId?:string){
 const page=await readSchemes(db,after,{productId});
 if(!page)return {next:null,changed:0,checked:0};
 const {products,saved,results,next}=page;
 const changed=new Set<string>();
 for(const p of products||[]){
  const overrides=(p.overrides||{}) as ProductOverrides;
  const source=storedSource(p);
  for(const market of markets){
   const models:PreliminaryModel[]=market==="ozon"?["ozon-fbo","ozon-fbs"]:market==="wb"?["wb-fbw","wb-fbs"]:["ym-fby","ym-fbs"];
   const keys=models.map(model=>p.id+":"+model);
   const missing=keys.map(key=>{
    const calc=results.get(key);
    return calc&&calc.source_version_id===p.source_version_id&&calc.status==="needs_input"&&
     calc.missing?.includes("Категория "+market.toUpperCase())?calc:null;
   });
   if(!missing.some(Boolean))continue;
   const previous=keys.map(k=>(saved.get(k)?.data||{}) as Settings);
   const protectedPair=previous.some(hasCategory)||!missing.every(Boolean);
   const pair=protectedPair?[]:automaticSettings({name:p.name,full_name:p.full_name,attributes:p.attributes,overrides},market);
   // An interrupted run can resume the second scheme from the same automatic match.
   const recover=previous.find(x=>x.categorySource==="panda-auto"&&x.autoBatch);
   if(!pair.length&&!recover)continue;
   const batch=recover?.autoBatch??new Date().toISOString();
   const sibling=recover?automaticSettings({name:p.name,full_name:p.full_name,attributes:p.attributes,overrides},market):[];
   const sameMatch=recover&&sibling.some(x=>x.data.categoryId===recover.categoryId&&
    x.data.categoryGroup===recover.categoryGroup&&x.data.categoryVersion===recover.categoryVersion&&
    ("categoryPath" in x.data?x.data.categoryPath:undefined)===recover.categoryPath);
   for(const [i,model] of models.entries()){
    const prior=saved.get(keys[i]),data=previous[i],calc=missing[i];
    if(!calc)continue;
    const resume=data.categorySource==="panda-auto"&&data.autoBatch===batch;
    if(!resume&&hasCategory(data))continue;
    const choice=(sameMatch?sibling:pair).find(x=>x.model===model);
    if(!resume&&!choice)continue;
    const next=resume?data:{...data,...choice!.data,autoBatch:batch};
    if(!await saveScheme(db,p,source,model,calc,prior,next,resume))break;
    changed.add(p.id);
   }
  }
 }
 return {checked:products.length,changed:changed.size,next};
}
