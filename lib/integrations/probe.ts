import "server-only";
import {getIntegrationSecret,type SecretName} from "./secrets";
export const SERVICES=["ozon-seller","ozon-performance","wildberries","yandex-market","mpstats"] as const;
export type Service=typeof SERVICES[number];
type Check={label:string;ok:boolean;status:number|null;message:string};
const keys:Record<Service,SecretName[]>={
 "ozon-seller":["ozon_seller_client_id","ozon_seller_api_key"],
 "ozon-performance":["ozon_performance_client_id","ozon_performance_client_secret"],
 wildberries:["wb_read_token","wb_finance_token","wb_promotion_token","wb_supplies_api_token"],
 "yandex-market":["yandex_api_key","yandex_api_key_full","yandex_campaign_id"],
 mpstats:["mpstats_token"]
};
const message=(status:number)=>status===401?"Ключ не принят":status===403?"Недостаточно прав":status===429?"Лимит запросов; повторите позже":status>=500?"Сервис временно недоступен":"Запрос проверки отклонён";
type ProbeResponse={check:Check;body:unknown};
async function probe(label:string,url:string,init:RequestInit={},json=false):Promise<ProbeResponse>{
 try{
  const r=await fetch(url,{...init,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!r.ok){await r.body?.cancel().catch(()=>{});return {check:{label,ok:false,status:r.status,message:message(r.status)},body:null}}
  if(!json){await r.body?.cancel().catch(()=>{});return {check:{label,ok:true,status:r.status,message:"Доступ подтверждён"},body:null}}
  const body:unknown=await r.json();
  if(!body||typeof body!=="object")return {check:{label,ok:false,status:r.status,message:"Неожиданный формат ответа"},body:null};
  return {check:{label,ok:true,status:r.status,message:"Доступ подтверждён"},body};
 }catch{return {check:{label,ok:false,status:null,message:"Сетевой сбой или тайм-аут проверки"},body:null}}
}
const absent=(label:string):Check=>({label,ok:false,status:null,message:"Реквизиты не настроены"});
const obj=(x:unknown):Record<string,unknown>=>x&&typeof x==="object"?x as Record<string,unknown>:{};
const list=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
export async function verifyIntegration(service:Service,candidate:Record<string,string>={},current=false){
 const effective:Record<string,string>={};
 await Promise.all(keys[service].map(async k=>{effective[k]=candidate[k]??(await getIntegrationSecret(k))??""}));
 const checks:Check[]=[];
 const has=(k:string)=>current||Object.hasOwn(candidate,k);
 const jsonHeaders={"Content-Type":"application/json"};
 if(service==="ozon-seller"){
  const id=effective.ozon_seller_client_id,key=effective.ozon_seller_api_key;
  if(!id||!key)checks.push(absent("Ozon Seller"));
  else{
   const r=await probe("Ozon Seller: роли ключа","https://api-seller.ozon.ru/v1/roles",{method:"POST",headers:{...jsonHeaders,"Client-Id":id,"Api-Key":key},body:"{}"},true);
   checks.push(r.check);
   if(r.check.ok){
    const roles=list(obj(r.body).roles);
    const methods=new Set(roles.flatMap(x=>list(obj(x).methods)).map(x=>typeof x==="string"?x:String(obj(x).name??"")));
    const required=["/v3/product/list","/v3/posting/fbo/list","/v1/analytics/stocks","/v1/finance/accrual/by-day","/v3/supply-order/list","/v3/supply-order/get","/v1/supply-order/bundle","/v3/product/info/list","/v1/cluster/list"];
    const missing=required.filter(x=>!methods.has(x)&&!methods.has(x.slice(1)));
    checks.push({label:"Ozon Seller: методы синхронизации",ok:missing.length===0,status:missing.length?403:200,message:missing.length?"Не подтверждены методы: "+missing.join(", "):"Необходимые методы доступны"});
    const expires=obj(r.body).expires_at;
    if(typeof expires==="string"&&Number.isFinite(Date.parse(expires))&&Date.parse(expires)<=Date.now())checks.push({label:"Срок действия",ok:false,status:401,message:"Срок действия ключа истёк"});
   }
  }
 }else if(service==="ozon-performance"){
  const client_id=effective.ozon_performance_client_id,client_secret=effective.ozon_performance_client_secret;
  if(!client_id||!client_secret)checks.push(absent("Ozon Performance"));
  else{
   const r=await probe("Ozon Performance: получение токена","https://api-performance.ozon.ru/api/client/token",{method:"POST",headers:jsonHeaders,body:JSON.stringify({client_id,client_secret,grant_type:"client_credentials"})},true);
   const token=obj(r.body).access_token;
   checks.push(r.check.ok&&typeof token!=="string"?{...r.check,ok:false,message:"Токен не получен"}:r.check);
   if(r.check.ok&&typeof token==="string"&&token)checks.push((await probe("Ozon Performance: кампании","https://api-performance.ozon.ru/api/client/campaign?page=1&pageSize=100",{headers:{Authorization:"Bearer "+token}})).check);
  }
 }else if(service==="wildberries"){
  const endpoints=[["wb_read_token","Чтение статистики","statistics-api.wildberries.ru"],["wb_read_token","Аналитика","seller-analytics-api.wildberries.ru"],["wb_finance_token","Финансы","finance-api.wildberries.ru"],["wb_promotion_token","Реклама","advert-api.wildberries.ru"],["wb_supplies_api_token","Поставки","supplies-api.wildberries.ru"]];
  await Promise.all(endpoints.filter(([k])=>has(k)).map(async ([k,label,host])=>{
   const token=effective[k];if(!token){checks.push(absent(label));return}
   const r=await probe("WB: "+label,"https://"+host+"/ping",{headers:{Authorization:token}},true);
   const status=String(obj(r.body).Status??obj(r.body).status??"").toUpperCase();
   checks.push(r.check.ok&&status!=="OK"?{...r.check,ok:false,message:"Не подтверждён доступ к категории"}:r.check);
  }));
 }else if(service==="yandex-market"){
  const id=effective.yandex_campaign_id;
  if(!/^\d+$/.test(id))checks.push(absent("Яндекс: ID кампании"));
  else for(const [k,label,required] of [["yandex_api_key","Основной ключ",["INVENTORY_AND_ORDER_PROCESSING","OFFERS_AND_CARDS_MANAGEMENT"]],["yandex_api_key_full","Финансы и реклама",["FINANCE_AND_ACCOUNTING","PROMOTION"]]] as const){
   if(!has(k)&&!has("yandex_campaign_id"))continue;
   const tokens=effective[k].split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
   if(!tokens.length){checks.push(absent("Яндекс: "+label));continue}
   const scopes=new Set<string>();
   for(const token of tokens){
    const headers={"Api-Key":token,...jsonHeaders};
    const r=await probe("Яндекс: "+label+" / права","https://api.partner.market.yandex.ru/v2/auth/token",{method:"POST",headers,body:"{}"},true);
    checks.push(r.check);
    if(!r.check.ok)continue;
    for(const s of list(obj(obj(obj(r.body).result).apiKey).authScopes))if(typeof s==="string")scopes.add(s);
    const c=await probe("Яндекс: "+label+" / кампания","https://api.partner.market.yandex.ru/v2/campaigns/"+id,{headers},true);
    const campaign=obj(obj(c.body).campaign);
    checks.push(c.check.ok&&(String(campaign.id??"")!==id||campaign.apiAvailability!=="AVAILABLE")?{...c.check,ok:false,message:"Кампания не подтверждена или доступ отключён"}:c.check);
   }
   const missing=required.filter(s=>!scopes.has("ALL_METHODS")&&!scopes.has("ALL_METHODS_READ_ONLY")&&!scopes.has(s)&&!scopes.has(s+"_READ_ONLY"));
   checks.push({label:"Яндекс: "+label+" / разрешения",ok:missing.length===0,status:missing.length?403:200,message:missing.length?"Не подтверждены права: "+missing.join(", "):"Необходимые права подтверждены"});
  }
 }else{
  const token=effective.mpstats_token;
  if(!token)checks.push(absent("MPStats"));
  else checks.push((await probe("MPStats: категории WB","https://mpstats.io/api/analytics/v1/wb/category/list",{method:"POST",headers:{...jsonHeaders,"X-Mpstats-TOKEN":token},body:"{}"},true)).check);
 }
 return {ok:checks.length>0&&checks.every(x=>x.ok),checks,checkedAt:new Date().toISOString()};
}
