import type {Line,ConfirmedReturn} from './finance';
import type {Model} from './finance-orders';
import {financialReport,type Listing,type Rate,type OrderQuantity} from './finance-profit';

const rub=(value:number|null)=>value===null?null:value/100;
type Inputs={
 from:string;to:string;lines:Line[];orders:OrderQuantity[];models:Map<string,Model>;
 rates:Rate[];listings:Listing[];returns:ConfirmedReturn[];managers:Map<string,string>;
 report:ReturnType<typeof financialReport>;daily:{day:string;orders:number|null}[];
};

// The parent, both cards and their downloads must use one snapshot, one
// delivery projection and one choice of advertising attribution.
export function financeSchemes({from,to,lines,orders,models,rates,listings,returns,managers,report,daily}:Inputs){
 const within=(day:string)=>day>=from&&day<=to;
 const model=(id:string)=>models.get(String(id))??'unknown';
 const relevant=lines.filter(l=>l.source==='income'?within(l.orderDate):
  within(l.serviceDate)&&(!l.orderId||within(l.orderDate)));
 const unknownOrders=orders.some(o=>within(o.order_date)&&model(o.order_id)==='unknown');
 const unknownIncome=relevant.some(l=>l.source==='income'&&(!l.orderId||model(l.orderId)==='unknown'));
 const other=orders.some(o=>within(o.order_date)&&model(o.order_id)==='other')||
  relevant.some(l=>l.orderId&&model(l.orderId)==='other');
 const unassigned=relevant.some(l=>l.source==='expense'&&l.orderId&&model(l.orderId)==='unknown');
 const warnings:string[]=[];
 if(!report.ordersComplete)warnings.push('Количество заказов за период не подтверждено.');
 if(unknownOrders||unknownIncome||unassigned)warnings.push('Для части операций неизвестна схема. В детализации только подтверждённые позиции.');
 if(other)warnings.push('Операции других схем учтены только в общем отчёте.');
 const note='Заказы в штуках по дате создания. Выкупы по дате доставки. Отмены включают невыкупы по финансовому отчёту. Сумма заказов включает баллы и субсидии, исключает отменённые заказы.';
 const calculate=(scheme:'fby'|'fbs')=>financialReport(
  lines.filter(l=>l.orderId&&model(l.orderId)===scheme),from,to,rates,listings,
  orders.filter(o=>model(o.order_id)===scheme),report.ordersComplete,returns);
 const fby=calculate('fby'),fbs=calculate('fbs');
 // A difference in common costs is expected. Check additive measures by SKU
 // so an omission cannot be offset by a duplicate on another product.
 const index=(r:typeof report)=>new Map(r.rows.map(row=>[row.article,row]));
 const a=index(fby),b=index(fbs);
 const dailyOrders=new Map<string,number>(),seen=new Set<string>();
 for(const o of orders){
  if(!within(o.order_date))continue;
  const key=JSON.stringify([o.order_id,o.item_id]);
  if(o.item_id!=null&&seen.has(key))continue;
  seen.add(key);
  dailyOrders.set(o.order_date,(dailyOrders.get(o.order_date)??0)+o.quantity);
 }
 const dailyMismatch=report.ordersComplete&&daily.some(d=>d.orders!==(dailyOrders.get(d.day)??0));
 const mismatch=dailyMismatch||!other&&!unknownOrders&&!unknownIncome&&report.rows.some(r=>
  (['orders','cancelledTotal','buyouts','income'] as const).some(k=>
   (r[k]??0)!==(a.get(r.article)?.[k]??0)+(b.get(r.article)?.[k]??0)));
 if(mismatch)warnings.push('Сверка схем с общим отчётом не пройдена. Итоги схем скрыты.');
 const money=(cents:number)=>(cents/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽';
 const common=Object.entries(report.common).filter(([,cost])=>cost!==0).map(([name,cost])=>name+' '+money(cost));
 const reconciliation=common.length?'Общие расходы за период '+money(report.totals.common)+' ('+common.join(', ')+').':'';
 const warning=warnings.join(' ');
 function group(source:typeof report){
  let amount:number|null=source.ordersComplete?0:null;
  let cancelled=0;
  const rows=source.rows.map(r=>{
   const manager=managers.get(r.master_code??'article:'+r.article);
   if(amount!==null)amount=r.orderValue===null?null:amount+r.orderValue;
   cancelled+=r.cancelledTotal;
   return {article:r.article,name:r.name,master_code:r.master_code,manager:manager??'Не назначен',
    orders:r.orders,cancelled:r.cancelledTotal,buyouts:r.buyouts,orderAmount:rub(r.orderValue),
    revenue:rub(r.income),charges:rub(r.expense),cogs:rub(r.cogs),mayak:rub(r.mayak),
    advertising:rub(r.advertising),storage:rub(r.storage),packing:rub(r.packing),profit:rub(r.result),
    details:r.details.flatMap(d=>d.amount===null?[]:[{...d,amount:d.amount/100}]),
    note:[...r.dataGaps,...(manager?[]:['Нет КМ'])].join('; ')};
  });
  const incomplete=unknownOrders||mismatch||!source.ordersComplete;
  const info=[warning,note,'Общие расходы без привязки к заказу остаются в общем финансовом результате.',reconciliation,
   amount===null?'Сумма заказов не подтверждена по всем позициям.':''].filter(Boolean).join(' ');
  return {orders:incomplete?null:source.totals.orders,cancelled:unknownIncome||incomplete?null:cancelled,
   amount:incomplete?null:rub(amount),
   sheet:{ok:true,source:'Яндекс Маркет · заказы кабинета и финансовые операции по ID заказа',note:info,rows}};
 }
 return {ok:true,note:'',warning,schemes:{fbo:group(fby),fbs:group(fbs)}};
}
