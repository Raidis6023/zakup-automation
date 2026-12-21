import {currentBook} from "./commission-store";
import {identity,normalize as norm,rate,type CategoryMarket} from "./commission-format";
export type {CategoryMarket} from "./commission-format";

export type MarketplaceCategory={
 key:string;market:CategoryMarket;name:string;category:string;group:string;path:string;
 rates:{fbo?:[number,number,number];fbs?:[number,number,number];fby?:number;ymFbs?:number};
 insuranceFactors?:{upTo300:number;above300:number};version:string;conflict:boolean;asOf:string;
};

const cache=new Map<CategoryMarket,{version:string;items:MarketplaceCategory[];exact:Map<string,MarketplaceCategory|null>}>();
function registry(market:CategoryMarket){
 const {version,asOf,rows}=currentBook(market);
 const previous=cache.get(market);
 if(previous?.version===version)return previous;
 const unique=new Map<string,MarketplaceCategory>();
 const exact=new Map<string,MarketplaceCategory|null>();
 const seen=new Map<string,MarketplaceCategory>();
 for(const row of rows){
  const name=row[0], category=market==="ozon"?row[1]:name;
  const group=market==="ozon"?row[2]:row[1].split(" / ")[0];
  if(market==="ozon"&&[name,category,group].some(x=>norm(x).includes("ozon fresh")))continue;
  const path=market==="ozon"?[group,category,name].join(" / "):row[1];
  const id=identity(market,row);
  const rates:MarketplaceCategory["rates"]=market==="ozon"?{
   fbo:[rate(row[3]),rate(row[4]),rate(row[5])],
   fbs:[rate(row[6]),rate(row[7]),rate(row[8])]
  }:{fby:rate(row[2]),ymFbs:rate(row[3])};
  const old=seen.get(id);
  const key=id+"#"+row.slice(market==="ozon"?3:2).map(rate).join(",");
  if(unique.has(key))continue;
  if(old)old.conflict=true;
  const item:MarketplaceCategory={market,name,category,group,path,key,rates,asOf,version,conflict:!!old};
  if(market==="ozon")item.insuranceFactors={upTo300:rate(row[9]),above300:rate(row[10])};
  unique.set(key,item);
  seen.set(id,item);
  const label=norm(name);
  exact.set(label,exact.has(label)?null:item);
 }
 if(market==="ym"){
  // A matching branch name does not identify a concrete subcategory.
  const parents=new Set<string>();
  for(const c of unique.values()){
   const levels=c.path.split(" / ");
   for(let i=1;i<levels.length;i++)parents.add(norm(levels.slice(0,i).join(" / ")));
  }
  for(const [label,c] of exact)if(c&&parents.has(norm(c.path)))exact.set(label,null);
 }
 const result={version,items:[...unique.values()],exact};
 cache.set(market,result);
 return result;
}
export async function marketplaceCategories(market:CategoryMarket){return registry(market).items}
export function matchProduct(market:CategoryMarket,title:string){
 const base=norm(title.split(/[,;\n]/)[0]);
 const name=base==="набор ватных палочек"?"ватные палочки":base;
 const item=registry(market).exact.get(name);
 // Do not infer a category from a substring or a common parent.
 return item && !item.conflict && name.length>=3 && name!=="все товары" ? item : null;
}
export function categorySettings(c:MarketplaceCategory){
 const common={categoryId:c.category,categoryType:c.name,categoryGroup:c.group,categoryPath:c.path,
  categorySource:"panda-local",categoryVersion:c.version,categoryConfirmedAt:new Date().toISOString()};
 if(c.market==="ym")return [
  {model:"ym-fby",data:{...common,categoryCommissionRate:c.rates.fby!}},
  {model:"ym-fbs",data:{...common,categoryCommissionRate:c.rates.ymFbs!}}
 ];
 return [c.rates.fbo!,c.rates.fbs!].map(([upTo100,upTo300,above300],i)=>({
  model:i===0?"ozon-fbo":"ozon-fbs",
  data:{...common,categoryCommissionRate:above300,ozonCommissionRates:{upTo100,upTo300,above300},ozonInsuranceFactors:c.insuranceFactors!}
 }));
}
export async function searchMarketplaceCategories(market:CategoryMarket,query:string){
 const q=norm(query);
 if(q.length<2)return {items:[] as MarketplaceCategory[],total:0};
 const matches=(await marketplaceCategories(market)).filter(c=>[c.name,c.category,c.path].some(v=>norm(v).includes(q)));
 matches.sort((a,b)=>{
  const rank=(c:MarketplaceCategory)=>norm(c.name)===q?0:norm(c.name).startsWith(q)?1:norm(c.name).includes(q)?2:3;
  return rank(a)-rank(b)||a.path.localeCompare(b.path,"ru");
 });
 return {items:matches.slice(0,35),total:matches.length};
}
export async function findMarketplaceCategory(market:CategoryMarket,id:string){
 return (await marketplaceCategories(market)).find(c=>c.key===id)||null;
}
