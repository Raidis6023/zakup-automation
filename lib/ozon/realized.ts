export type Movement={sku:string;rate_day:string|null;sold:number;returned:number};
type Rate={valid_from:string;unit_cost_rub:number};
export type Basis={sold:number;returned:number;cost:number|null;freight:number|null;date:string|null};
function price(history:Rate[],date:string|null){
 // An undated refund is safe only if the rate never changed in the available history.
 if(!date&&new Set(history.map(x=>Number(x.unit_cost_rub))).size!==1)return null;
 const row=date?history.filter(x=>x.valid_from<=date).at(-1):history.at(-1);
 return row&&Number.isFinite(Number(row.unit_cost_rub))?Number(row.unit_cost_rub):null;
}
export function realize(rows:Movement[],cost:Rate[],freight:Rate[]){
 const basis:Basis[]=rows.map(r=>({sold:Number(r.sold),returned:Number(r.returned),date:r.rate_day,
   cost:price(cost,r.rate_day),freight:price(freight,r.rate_day)}));
 const net=basis.reduce((s,x)=>s+x.sold-x.returned,0);
 function amount(key:'cost'|'freight'){
   if(basis.some(x=>x[key]===null))return null;
   return basis.reduce((s,x)=>s+Math.round(x[key]!*100)*(x.sold-x.returned),0)/100;
 }
 return {basis,net,cogs:amount('cost'),mayak:amount('freight')};
}
