import type {Basis} from './realized';

export type ProfitInput={basis?:Basis[];allocated_seller_ppc?:number;unit_cost?:number|null;mayak_unit?:number|null;packing_expense?:number|null};
export function profitFormulas(input:ProfitInput,i:number,manager:boolean){
 const b=input.basis??[];
 const units=manager?'K':'M',rate='O';
 const sold=b.reduce((sum,x)=>sum+x.sold,0),returns=b.reduce((sum,x)=>sum+x.returned,0);
 const expressions:Record<string,string>={};
 if(input.basis){
  expressions[units]=sold+'-'+returns;
  for(const [key,col,unit] of [['cost','N',rate],['freight','P','Q']] as const){
   if(b.some(x=>x[key]==null))continue;
   const rates=new Map<number,number>();
   for(const x of b)rates.set(x[key]!, (rates.get(x[key]!)??0)+x.sold-x.returned);
   const terms=[...rates].map(([price,count])=>'('+count+'*'+price+')');
   const displayed=key==='cost'?input.unit_cost:input.mayak_unit;
   const same=rates.size===0||(rates.size===1&&(displayed===undefined||rates.has(Number(displayed))));
   expressions[col]=same?'ROUND('+units+i+'*'+unit+i+',2)':'ROUND('+terms.join('+')+',2)';
  }
 }
 const ppc=Number(input.allocated_seller_ppc??0);
 if(manager){
  expressions.F='ROUND(W'+i+'-N'+i+'-P'+i+'-X'+i+'+('+ppc+'),2)';
  expressions.H='ABS(Y'+i+')';
  for(const [target,num,den] of [['I','H','G'],['R','F','G'],['S','F','H'],['T','F','K']])
   expressions[target]='IF('+den+i+'>0,'+num+i+'/'+den+i+',"")';
 }else{
  expressions.E='ROUND(G'+i+'-N'+i+'-P'+i+'-'+Number(input.packing_expense??0)+'+('+ppc+'),2)';
  expressions.I='IF(F'+i+'>0,ABS(H'+i+')/F'+i+'*100,"")';
 }
 return expressions;
}
