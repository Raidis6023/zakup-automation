'use client';

export type ExcelCell=string|number|boolean|null|undefined;
export type ExcelSheet={name:string;formulas?:Record<string,string>[];rows:Array<Record<string,ExcelCell>>};

const safe=(value:ExcelCell):ExcelCell=>{
 if(typeof value!=='string')return value;
 return /^[=+@-]/.test(value)?"'"+value:value;
};
const sheetName=(value:string)=>value.replace(/[\\/?*\[\]:]/g,' ').trim().slice(0,31)||'Лист';

export async function downloadFinanceWorkbook(filename:string,sheets:ExcelSheet[]){
 const XLSX=await import('xlsx');
 const book=XLSX.utils.book_new();
 for(const source of sheets){
  const rows=source.rows.length?source.rows:[{Статус:'Нет строк для выгрузки'}];
  const normalized=rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,safe(value)])));
  const sheet=XLSX.utils.json_to_sheet(normalized,{cellDates:false});
  const headers=Object.keys(normalized[0]??{});
  headers.forEach((header,c)=>{
   // Percent columns here already contain percentage points, not ratios.
   const format=/рентабельность/i.test(header) ? "0"
    : /CTR|конверси|CPC|CPM/i.test(header) ? "#,##0.00"
    : /цена (закуп|продаж)|ДРР|маржинальность|ROI/i.test(header) ? "#,##0.0"
    : /₽\s*\/\s*шт|на единицу/i.test(header) ? "#,##0.00"
    : /₽|, шт/i.test(header) ? "#,##0" : null;
   if(!format)return;
   for(let r=1;r<=normalized.length;r++){
    const cell=sheet[XLSX.utils.encode_cell({r,c})];
    if(cell?.t==="n")cell.z=format;
   }
  });
  source.formulas?.forEach((row,index)=>{
   for(const [column,formula] of Object.entries(row)){
    const cell=sheet[column+(index+2)];
    if(cell?.t==='n'&&Number.isFinite(cell.v))cell.f=formula;
   }
  });
  sheet['!cols']=headers.map(header=>({
   wch:Math.min(42,Math.max(12,header.length+2,...normalized.map(row=>String(row[header]??'').length+2)))
  }));
  sheet['!autofilter']={ref:XLSX.utils.encode_range({s:{r:0,c:0},e:{r:Math.max(0,normalized.length),c:Math.max(0,headers.length-1)}})};
  delete sheet['!merges'];
  XLSX.utils.book_append_sheet(book,sheet,sheetName(source.name));
 }
 XLSX.writeFile(book,filename,{compression:true});
}
