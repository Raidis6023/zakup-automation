// WB Finance uses integer row identifiers, not a row count. The current
// Node 22/24 runtime supports JSON.parse's reviver source context.
export function exactFinanceId(value,zero=false){
 const id=typeof value==="string"?value:typeof value==="number"&&Number.isSafeInteger(value)?String(value):"";
 if(!/^(0|[1-9]\d{0,18})$/.test(id)||BigInt(id)>9223372036854775807n||(!zero&&id==="0"))throw Error("WB_FINANCE_INVALID_ID");
 return id;
}
export function parseFinanceJson(raw){
 return JSON.parse(raw,(key,value,context)=>{
  if(["rrdId","reportId","rrd_id","realizationreport_id"].includes(key)&&typeof value==="number"){
   if(typeof context?.source==="string"&&/^\d+$/.test(context.source))return exactFinanceId(context.source,key==="rrdId");
   return exactFinanceId(value,key==="rrdId");
  }
  return value;
 });
}
export function financeBody(from,to,period,cursor,limit=100000){
 const id=exactFinanceId(cursor,true);
 // rrdId is an int64 JSON number, NOT a string or JS floating point.
 return JSON.stringify({dateFrom:from+"T00:00:00+03:00",dateTo:to+"T23:59:59.999+03:00",period,limit}).slice(0,-1)+',"rrdId":'+id+'}';
}
const validDay=d=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
export function normalizeFinanceReports(rows,from,to){
 if(!Array.isArray(rows)||!rows.length)throw Error("WB_FINANCE_INVALID_REPORT_LIST");
 return rows.map(row=>{
  const id=exactFinanceId(row.reportId),a=String(row.dateFrom??"").slice(0,10),b=String(row.dateTo??"").slice(0,10);
  if(!validDay(a)||!validDay(b)||a>b||a>to||b<from||row.currency!=="RUB"||![1,2].includes(Number(row.reportType)))throw Error("WB_FINANCE_REPORT_SCOPE");
  const totals={};
  for(const key of ["forPaySum","deliveryServiceSum","paidStorageSum","paidAcceptanceSum","penaltySum","deductionSum"]){
   if(row[key]!=null)totals[key]=String(row[key]);
  }
  return {id,from:a,to:b,type:Number(row.reportType),currency:row.currency,totals};
 });
}
export function missingReportDays(from,to,reports){
 const out=[];
 for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000){
  const day=new Date(t).toISOString().slice(0,10);
  if(!reports.some(r=>r.from<=day&&r.to>=day))out.push(day);
 }
 return out;
}
// Exact decimal accumulation. Scale eight is more than the precision of the
// documented money fields; do not silently round a malformed provider value.
const decimal=v=>{
 const m=/^(-?)(\d+)(?:\.(\d{1,8}))?$/.exec(String(v));
 if(!m)throw Error("WB_FINANCE_INVALID_MONEY");
 return BigInt(m[1]+m[2]+(m[3]??"").padEnd(8,"0"));
};
const fields=[["forPay","forPaySum"],["deliveryService","deliveryServiceSum"],["paidStorage","paidStorageSum"],["paidAcceptance","paidAcceptanceSum"],["penalty","penaltySum"],["deduction","deductionSum"]];
export function validateFinancePage(rows,checkpoint,from,to){
 if(!Array.isArray(rows)||!rows.length)throw Error("WB_FINANCE_EMPTY_200");
 const current=BigInt(exactFinanceId(checkpoint.cursor,true)),ids=new Set(),reports=new Map(checkpoint.reports.map(r=>[r.id,r]));
 const seen={...checkpoint.seen},sums=structuredClone(checkpoint.sums),days={...checkpoint.days};
 let last=current;
 for(const row of rows){
  if(!row||typeof row!=="object")throw Error("WB_FINANCE_INVALID_ROW");
  const id=exactFinanceId(row.rrdId),reportId=exactFinanceId(row.reportId),n=BigInt(id);
  const identity=reportId+"|"+id;
  if(n<=current||ids.has(identity))throw Error("WB_FINANCE_DUPLICATE_OR_REPEATED_CURSOR");
  ids.add(identity);if(n>last)last=n;
  const report=reports.get(reportId),day=String(row.rrDate??row.rrdDt??row.rrdDate??"").slice(0,10);
  if(!report||row.currency!==report.currency||!validDay(day)||day<from||day>to)throw Error("WB_FINANCE_ROW_OUTSIDE_CONFIRMED_SCOPE");
  seen[reportId]=(seen[reportId]??0)+1;days[day]=(days[day]??0)+1;
  const bucket=sums[reportId]??={};
  for(const [field,total] of fields){
   // A missing value is not proof of zero; retain a comparable flag.
   if(row[field]===undefined||row[field]===null){bucket[total]=null;continue;}
   if(bucket[total]===null)continue;
   let amount=decimal(row[field]);
   if(field==="forPay"){if(String(row.docTypeName)==="Возврат")amount=amount>0n?-amount:amount;else if(String(row.docTypeName)!=="Продажа")continue;}
   bucket[total]=(BigInt(bucket[total]??"0")+amount).toString();
  }
 }
 const cursor=exactFinanceId(rows.at(-1).rrdId);
 if(BigInt(cursor)!==last)throw Error("WB_FINANCE_CURSOR_NOT_MAXIMUM");
 return {...checkpoint,cursor,seen,sums,days};
}
export function verifyFinanceTotals(checkpoint,from,to){
 const absent=[],differences=[],uncompared=[];
 for(const report of checkpoint.reports){
  // A range intersecting a weekly report need not contain its entire amount.
  if(!checkpoint.seen[report.id]){absent.push(report.id);continue;}
  if(report.from<from||report.to>to){uncompared.push(report.id);continue;}
  for(const [name,value] of Object.entries(report.totals)){
   const actual=checkpoint.sums[report.id]?.[name];
   if(actual==null){uncompared.push(report.id+":"+name);continue;}
   const diff=BigInt(actual)-decimal(value);
   if(diff>1000000n||diff< -1000000n)differences.push({reportId:report.id,field:name,differenceRub:Number(diff)/1e8});
  }
 }
 return {absent,differences,uncompared};
}
export function auditFinanceIdentities(rows){
 const seen=new Set();let duplicates=0,unidentified=0;
 for(const row of rows){
  try{
   const id=exactFinanceId(row.rrdId??row.rrd_id),report=exactFinanceId(row.reportId??row.realizationreport_id),currency=row.currency;
   if(typeof currency!=="string"||!currency)throw Error("Missing currency");
   const key=report+"|"+currency+"|"+id;
   if(seen.has(key))duplicates++;else seen.add(key);
  }catch{unidentified++;}
 }
 return {rows:rows.length,duplicates,unidentified};
}
