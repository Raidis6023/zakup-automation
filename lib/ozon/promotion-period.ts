export type PromotionRow={sku:string;campaign:string;kind:"click"|"order";expense:number};
export type PromotionPeriod={from:string;to:string;rows:PromotionRow[]};
const clean=(v:unknown)=>String(v??"").trim();
const iso=(v:string)=>v.split(".").reverse().join("-");
const checkDate=(d:string)=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;

export function validatePeriod(input:PromotionPeriod):PromotionPeriod{
 const {from,to,rows}=input;
 if(!checkDate(from)||!checkDate(to)||from>to||Date.parse(to)-Date.parse(from)>365*86400000)
   throw Error("Проверьте период отчёта Ozon");
 if(!Array.isArray(rows)||!rows.length||rows.length>10000)throw Error("Нужно от 1 до 10 000 строк рекламы");
 const seen=new Set<string>();
 let sum=0;
 const valid=rows.map(({sku,campaign,kind,expense},i)=>{
   if(!/^[1-9]\d{4,24}$/.test(sku)||!/^[1-9]\d{0,24}$/.test(campaign)||
     typeof sku!=="string"||typeof campaign!=="string"||
     (kind!=="click"&&kind!=="order")||!Number.isFinite(expense)||expense<0||expense>1e9)
     throw Error("Проверьте данные рекламы в строке "+(i+3));
   const id=kind+"|"+campaign+"|"+sku;
   if(seen.has(id))throw Error("Повтор SKU в кампании "+campaign);
   seen.add(id);
   sum+=expense;
   return {sku,campaign,kind,expense};
 });
 if(!(sum>0&&sum<1e10))throw Error("Проверьте сумму расходов");
 return {from,to,rows:valid};
}

export function parsePromotion(sheet:unknown[][]){
 const dates=clean(sheet[0]?.[0]).match(/^Период:\s*(\d\d\.\d\d\.\d{4})\s*[-–—]\s*(\d\d\.\d\d\.\d{4})$/i);
 if(!dates)throw Error("В первой строке нет периода отчёта Ozon");
 const fields=sheet[1]?.map(clean)??[];
 const [sku,kind,id,cost]=["SKU","Инструмент","ID кампании","Расход, ₽"].map(k=>fields.indexOf(k));
 if(Math.min(sku,kind,id,cost)<0)throw Error("Проверьте заголовки отчёта о продвижении");
 return validatePeriod({from:iso(dates[1]),to:iso(dates[2]),rows:sheet.slice(2).filter(r=>r.some(v=>clean(v))).map(r=>{
   const tool=clean(r[kind]);
   if(tool!=="Оплата за клик"&&!/^Оплата за заказ: (выбранные товары|все товары)$/.test(tool))throw Error("Неизвестный инструмент рекламы "+tool);
   const value=clean(r[cost]).replace(/\s/g,"").replace(",",".");
   return {sku:clean(r[sku]),campaign:clean(r[id]),kind:tool==="Оплата за клик"?"click":"order",expense:value?Number(value):NaN};
 })});
}

// A period statement is an alternative allocation basis, never a second
// invoice. Keep sub-kopeck precision until grouping by product.
export function promotionTotals(rows:PromotionRow[]){
 const bySku=new Map<string,number>();
 for(const r of rows)bySku.set(r.sku,(bySku.get(r.sku)??0)+r.expense);
 return [...bySku].map(([sku,expense])=>({sku,expense}));
}

export function promotionSplit(byOffer:Map<string,number>,direct:Map<string,number>){
 const result=new Map<string,number>();
 for(const [offer,amount] of byOffer){
   const booked=direct.get(offer)??0;
   // Leave any direct posting untouched. Only transfer the difference.
   const cents=Math.round(amount*100)+Math.round(booked*100);
   if(cents>0&&booked<=0)result.set(offer,-cents/100);
 }
 return result;
}
