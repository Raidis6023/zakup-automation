import wb from "@/data/wb-commission-categories.json";
import {normalize} from "./commission-format";
import {marketplaceCategories,categorySettings,type MarketplaceCategory} from "./marketplace-category-registry";
import type {WbCategory} from "./wb-category-registry";
import type {Marketplace} from "./model-config";

export type ProductText={name:string;full_name?:string|null;attributes?:Record<string,unknown>|null;overrides?:{productType?:string;name?:string;fullName?:string}|null};
type Entry=MarketplaceCategory|WbCategory;
type Term={item:Entry;label:string;tokens:string[];context:Set<string>;parent:boolean};
const ignore=new Set("для и из с в на под по от во со без к шт штук см мл мм кг гр л г цвет уп упаковка".split(" "));
const words=(s:string)=>(normalize(s).match(/[а-яa-z0-9]+/g)??[]).filter(x=>!ignore.has(x));
// Inflection only helps find candidates. A stem alone is not enough to confirm a category.
function stem(s:string){
 if(s==="чехол")return "чехл";
 if(s==="станок")return "станк";
 const base=s.replace(/(иями|ами|ями|ого|его|ому|ыми|ими|ая|яя|ый|ий|ой|ое|ее|ие|ые|ых|их|ую|юю|ов|ев|ей|ам|ям|ах|ях|ом|ем|ы|и|а|я|е|у|ю|о|ь)$/,"");
 return base.length>=3?base:s;
}
const tokens=(s:string)=>[...new Set(words(s).map(stem))];
const caches=new Map<Marketplace,{rows:Entry[];labels:Set<string>;index:Map<string,Term[]>}>();
function indexFor(market:Marketplace){
 const rows:Entry[]=market==="wb"?wb.records:marketplaceCategories(market);
 const old=caches.get(market);
 if(old?.rows===rows)return old;
 const parents=new Set<string>();
 if(market==="ym")for(const row of rows){
  if(!("path" in row))continue;
  const parts=row.path.split(" / ");
  for(let i=1;i<parts.length;i++)parents.add(normalize(parts.slice(0,i).join(" / ")));
 }
 const labels=new Set<string>();
 const index=new Map<string,Term[]>();
 for(const item of rows){
  const term:Term={item,label:normalize(item.name),tokens:tokens(item.name),
   context:new Set(tokens("path" in item?item.path:item.group)),
   parent:"path" in item&&parents.has(normalize(item.path))};
  labels.add(term.label);
  for(const word of term.tokens){
   if(!index.has(word))index.set(word,[]);
   index.get(word)!.push(term);
  }
 }
 const catalog={rows,labels,index};
 caches.set(market,catalog);
 return catalog;
}
const broad=new Set(["все товары","прочее","другое","комплект","набор","наборы","аксессуары","запчасти","товары","разное"]);
const synonyms:Record<string,string>={
 "набор ватных палочек":"ватные палочки","набор ватных дисков":"ватные диски",
 "щетка зубная":"зубная щетка","электрочайник":"электрический чайник",
 "чайник электрический":"электрический чайник","ножницы для кухни":"ножницы кухонные",
 "нож кухонный":"кухонный нож","сковородка":"сковорода",
 "кухонный смеситель":"смеситель","смеситель для кухни":"смеситель","смеситель для раковины":"смеситель"
};
// Catalog names may themselves contain commas and parentheses. Prefer the longest
// matching name before removing packaging, sizes and other trailing details.
function catalogPrefix(title:string,labels:Set<string>){
 const text=normalize(title);
 if(labels.has(text))return text;
 const breaks=[...title.slice(0,500).matchAll(/[,;\n(]/g)];
 for(const sep of breaks.reverse()){
  const prefix=normalize(title.slice(0,sep.index));
  if(labels.has(prefix))return prefix;
 }
 return null;
}
function query(p:ProductText,market:Marketplace,labels:Set<string>){
 const title=p.overrides?.productType?.trim()||p.overrides?.name||p.name;
 const catalogName=catalogPrefix(title,labels);
 const base=catalogName??normalize(title.split(/[,;\n(]/)[0])
  .replace(/\s+\d+(?:[хx×*]\d+)*\s*(?:шт\.?|штук|см|мм|мл|л|кг|г|вт|м)(?:\s+в упаковке)?$/,"")
  .replace(/\s+(?:белый|белая|белое|черная|черный|черное|серый|серая)$/,"").trim();
 const details=normalize([title,p.overrides?.fullName||p.full_name,...Object.values(p.attributes??{})].join(" ").slice(0,8000));
 let label=Object.hasOwn(synonyms,base)?synonyms[base]:base;
 if(market==="ozon"&&label==="коврик для мыши")label="коврик для мышки";
 if(market==="wb"&&label==="фен для волос")label="фены";
 let review=/(?:^| )без |\+| либо | или /.test(base);
 const razorSet=/^(?:бритвенн(?:ый набор|ые наборы)|набор для бритья)$/.test(base);
 if(razorSet){
  if(market==="ozon")label="набор для бритья";
  if(market==="wb")label="бритвенные наборы";
  if(market==="ym"){
   label="бритвенные станки мужские";
   const male=/мужск|для мужчин/.test(details),female=/женск|для женщин/.test(details);
   review=review||!male||female||!/стано[кч]|станк|ручка.*кассет|лезви/.test(details);
   if(female&&!male)label="бритвы и лезвия";
  }
 }
 if(/животн|кошек|собак/.test(details)&&!/животн|кошек|собак/.test(label))review=true;
 if(catalogName&&!razorSet)label=catalogName;
 const shave=market==="ym"&&razorSet;
 return {label,details,review,shave};
}
export function classifyProduct(p:ProductText,market:Marketplace){
 const {index,labels}=indexFor(market);
 const {label,details,review,shave}=query(p,market,labels);
 const input=tokens(label).slice(0,24);
 const context=new Set(tokens(details));
 const terms=new Set<Term>();
 for(const word of input)for(const term of index.get(word)??[])terms.add(term);
 if(shave)for(const word of tokens("бритвы и лезвия"))for(const term of index.get(word)??[]){
  if(term.label==="бритвы и лезвия"&&!term.parent)terms.add(term);
 }
 const scored=[];
 const qualifier=label.match(/^(чехол|подставка|аксессуар|запчасть|футляр|насадка|держатель|крышка|кабель|адаптер|ремень|шланг|картридж)\s/);
 for(const term of terms){
  const {item,tokens:t}=term;
  const hits=t.filter(w=>input.includes(w)).length;
  const exact=term.label===label;
  const complete=hits===t.length;
  const same=complete&&hits===input.length;
  const starts=t.every((w,i)=>input[i]===w);
  const related=t.filter(w=>!input.includes(w)&&context.has(w)).length;
  const pathHits=[...term.context].filter(w=>!t.includes(w)&&context.has(w)).length;
  if(/животн|кошек|собак/.test(label)&&!/животн|кошек|собак/.test(term.label))continue;
  if(qualifier&&(!t.includes(input[0])||hits<2&&!related))continue;
  if(shave&&term.label!=="бритвенные станки мужские"&&term.label!=="бритвы и лезвия")continue;
  if(!shave&&!complete&&hits+related<2&&t.length>1)continue;
  const score=(exact?100:same?80:shave?50:0)+50*hits/t.length+25*hits/input.length+
   (starts?8:0)+Math.min(8,related*4+pathHits*2)+(t[0]===input[0]?4:0);
  const safe=!review&&!term.parent&&!broad.has(term.label)&&term.label.length>=3&&
   !("conflict" in item&&item.conflict)&&
   (exact||same&&(t.length>=2||t[0].length>=5&&/^[а-я]+$/.test(t[0]))||
    starts&&complete&&t.length>=2&&input.slice(t.length).every(x=>/^\d+$|^(черн|бел|сер|красн|син|зелен|розов)$/.test(x)));
  scored.push({item,score,safe,term,complete});
 }
 scored.sort((a,b)=>b.score-a.score);
 const first=scored[0];
 const ambiguous=first&&scored.slice(1).some(x=>x.score>=first.score-10||x.term.label===first.term.label||
  x.complete&&x.term.tokens.length>first.term.tokens.length);
 const chosen=first?.safe&&!ambiguous?first.item:null;
 const suggestions=scored.filter(x=>x.score>=28&&(!x.term.parent||!shave&&x.term.label===label)).slice(0,4).map(x=>x.item);
 return {chosen,suggestions};
}

export function automaticSettings(p:ProductText,market:Marketplace){
 const {chosen}=classifyProduct(p,market);
 if(!chosen)return [];
 const stamp={categorySource:"panda-auto",categoryMatchedBy:p.overrides?.productType?"Тип товара":"Наименование"};
 if("rates" in chosen)return categorySettings(chosen).map(({model,data})=>({model,data:{...data,...stamp}}));
 return (["wb-fbw","wb-fbs"] as const).map(model=>({model,data:{
  ...stamp,categoryId:chosen.name,categoryGroup:chosen.group,categoryVersion:wb.updatedAt,
  categoryCommissionRate:model==="wb-fbw"?chosen.fbw:chosen.fbs
 }}));
}
export function productSuggestions(p:ProductText){
 return {ozon:classifyProduct(p,"ozon").suggestions,ym:classifyProduct(p,"ym").suggestions,
  wb:classifyProduct(p,"wb").suggestions};
}
