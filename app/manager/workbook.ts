import {profitFormulas} from "../../lib/ozon/profit-formulas";
import ExcelJS from "exceljs";
import { identity, labels, markets, products, ratio, sum, total, pendingOzonAdvertising, profitCoverage, type Figures, type MarketReport, type Period } from "./report";

type Value = string | number | null | undefined;
const rub = '#,##0;[Red](#,##0);0';
const unit = '#,##0.00;[Red](#,##0.00);0.00';
const price = '#,##0.0;[Red](#,##0.0);0.0';
const pct = '0.0%;[Red](0.0%);0.0%';
const profitability = '0%;[Red](0%);0%';
const qty = '#,##0;[Red](#,##0);0';
const colors = {
  regular: "FFFFFF", amount: "D8E4BC", ads: "B8CCE4", storage: "F2DCDB",
  units: "CCC0DA", cost: "C3D69B", stock: "DCE6F1", summary: "EAF1DE",
};
type Tone = keyof typeof colors;
type Column = [string, Tone, string?, number?];
const finance: Column[] = [
  ["Прибыль от продаж, ₽", "regular", rub], ["Выручка, ₽", "amount", rub],
  ["Реклама, ₽", "ads", rub], ["ДРР", "ads", pct], ["Хранение, ₽", "storage", rub],
  ["Выкупы, шт.", "units", qty],
];
const figures = (r: Figures) => [r.profit, r.revenue, r.advertising, ratio(r.advertising, r.revenue), r.storage, r.buyouts];

function paint(cell: ExcelJS.Cell, tone: Tone, strong = false, format?: string) {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + colors[tone] } };
  cell.font = { name: "Calibri", size: 11, bold: strong, color: { argb: "FF1C283A" } };
  cell.border = { bottom: { style: "thin", color: { argb: "FFBCC6CF" } } };
  if (format) cell.numFmt = format;
}

function table(sheet: ExcelJS.Worksheet, columns: Column[], rows: Value[][], frozen: number) {
  sheet.views = [{ state: "frozen", xSplit: frozen, ySplit: 1 }];
  sheet.columns = columns.map(([header,,, width]) => ({ header, width: width ?? 18 }));
  sheet.getRow(1).height = 46;
  sheet.addRows(rows);
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + rows.length, column: columns.length } };
  sheet.eachRow((row, i) => {
    columns.forEach(([, tone, format], j) => {
      const cell = row.getCell(j + 1);
      paint(cell, i === 1 && tone === "regular" ? "summary" : tone, i === 1, i === 1 ? undefined : format);
      if (i === 1) cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    });
  });
}

function extraColumn(name: string): Column {
  const tone = /хранен/i.test(name) ? "storage" : /реклам|логистик/i.test(name) ? "ads"
    : /в пути|остатк/i.test(name) ? "stock" : /шт\./.test(name) ? "units" : "cost";
  return [name, tone, name.endsWith("₽") ? rub : undefined, Math.min(45, Math.max(18, name.length / 2))];
}

function extraIndex(sheet:ExcelJS.Worksheet,name:string){
  const header=sheet.getRow(1).values as unknown[];
  const i=header.indexOf(name);
  return i>0?sheet.getColumn(i).letter:null;
}
export function buildWorkbook(input: MarketReport[], period: Period, catalog: Record<string, string>) {
  const reports = markets.flatMap(m => input.filter(r => r.market === m));
  if (!reports.length) throw Error("Не выбраны площадки");
  const book = new ExcelJS.Workbook();
  const summary = book.addWorksheet("Сводка");
  const rows = products(reports, catalog);
  const index = new Map(rows.map(r => [r.id, r]));
  const all = total(reports.map(r => r.totals));
  const groups = [...reports, {
    market: null, totals: all, items: reports.flatMap(r => r.items),
    adjustment: sum(reports.map(r => r.adjustment)), warnings: reports.flatMap(r => r.warnings),
  }].map(g => ({ ...g, direct: total(g.items) }));
  type Group = (typeof groups)[number];
  const line = (label: string, read: (g: Group) => Value, tone: Tone, format?: string, strong = false) => {
    const row = summary.addRow([label, ...groups.map(read)]);
    for (let i = 1; i <= groups.length + 1; i++) {
      paint(row.getCell(i), i === 1 && !strong ? "regular" : tone, strong || i === groups.length + 1, i > 1 ? format : undefined);
    }
    return row;
  };
  summary.views = [{ state: "frozen", xSplit: 1, ySplit: 3 }];
  summary.getColumn(1).width = 42;
  groups.forEach((_, i) => { summary.getColumn(i + 2).width = 26; });
  line("Финансовый результат • ПАНДА", g => g.market ? labels[g.market] : "Итого", "amount", undefined, true);
  line("Период", () => period.from.split("-").reverse().join(".") + " – " + period.to.split("-").reverse().join("."), "regular");
  line("По всем начислениям", () => "", "summary", undefined, true);
  line("Выручка, ₽", g => g.totals.revenue, "amount", rub);
  line("Прибыль от продаж, ₽", g => g.totals.profit, "regular", rub, true);
  line("Рентабельность", g => ratio(g.totals.profit, g.totals.revenue), "regular", profitability);
  line("Заказы, шт.", g => g.totals.orders, "units", qty);
  line("Выкупы, шт.", g => g.totals.buyouts, "units", qty);
  line("Реклама по начислениям, ₽", g => g.totals.advertising, "ads", rub);
  line("ДРР", g => ratio(g.totals.advertising, g.totals.revenue), "ads", pct);
  line("Хранение, ₽", g => g.totals.storage, "storage", rub);
  line("Результаты по товарам", () => "", "summary", undefined, true);
  line("Прибыль по товарам, ₽", g => g.direct.profit, "regular", rub);
  line("Нераспределённые начисления, ₽", g => g.adjustment, "cost", rub);
  line("Реклама по товарам, ₽", g => g.direct.advertising, "ads", rub);
  line("Себестоимость, ₽", g => sum(g.items.map(r => r.cost)), "cost", rub);
  line("ТК Маяк, ₽", g => sum(g.items.map(r => r.mayak)), "cost", rub);
  line("Артикулы без ЕНОТа", g => g.items.filter(r => !r.code).length, "regular", qty);
  line("Артикулы без расчёта прибыли", g => g.items.filter(r => r.profit == null).length, "regular", qty);
  line("Прибыль по рассчитанным дням и товарам с корректировками, ₽ (предв.)",g=>profitCoverage(g.market?reports.filter(r=>r.market===g.market):reports).partial,"regular",rub);
  line("Источник рекламы",g=>g.market?reports.find(r=>r.market===g.market)?.adBasis:"Начисления","summary");
  line("Кампании, справочно (не вычитать), ₽",g=>g.market?reports.find(r=>r.market===g.market)?.campaignSpend:null,"ads",rub);
  const status = line("Полнота данных", g => g.warnings.length ? g.market ? g.warnings.join(" ") : "Предварительно" : "Без предупреждений", "summary");
  status.height = Math.min(400, 25 + 15 * Math.ceil(Math.max(...reports.map(r => r.warnings.join(" ").length)) / 21));
  status.alignment = { vertical: "middle", wrapText: true };

  for (const report of reports) {
    const extra = [...new Set(report.items.flatMap(i => Object.keys(i.details)))];
    const columns: Column[] = [
      ["ЕНОТ", "regular"], ["Артикул", "regular", undefined, 26], ["КМ", "regular"], ["Товар", "regular", undefined, 52],
      ["% от оборота", "units", pct], ...finance,
      ["Заказы, шт.", "units", qty], ["Отмены, шт.", "units", qty],
      ["Себестоимость, ₽", "cost", rub], ["Цена закупа, ₽/шт.", "cost", price],
      ["ТК Маяк, ₽", "cost", rub], ["ТК Маяк, ₽/шт.", "cost", unit],
      ["Рентабельность", "regular", profitability], ["ROAS", "stock", "0.00"], ["Прибыль, ₽/шт.", "regular", unit],
      ["ABC по ЕНОТу", "regular"], ["Недостающие данные", "regular", undefined, 42],
      ...extra.map(extraColumn),
      ...(report.market==="yandex"?[["Прибыль за рассчитанные дни (предв.), ₽","regular",unit] as Column]:[]),
    ];
    table(book.addWorksheet(labels[report.market]), columns, report.items.map(item => [
      item.code, item.article, item.manager, item.name, ratio(item.revenue, report.totals.revenue),
      ...figures(item), item.orders, item.cancellations, item.cost, item.costUnit, item.mayak, item.mayakUnit,
      ratio(item.profit, item.revenue), ratio(item.profit, item.advertising), ratio(item.profit, item.buyouts),
      index.get(identity(item))?.ranks[report.market], item.gaps.join(", "), ...extra.map(k => item.details[k]), ...(report.market==="yandex"?[item.dailyProfit??null]:[]),
    ]), 2);
  }
  const managerColumns: Column[] = reports.map(r => ["КМ " + labels[r.market], "regular"]);
  const abcColumns: Column[] = reports.map(r => ["ABC " + labels[r.market], "regular"]);
  table(book.addWorksheet("Товары"), [
    ["ЕНОТ", "regular"], ...managerColumns, ["Название товара из Озона", "regular", undefined, 52],
    ...finance, ...abcColumns, ["Артикулы", "regular", undefined, 42],
  ], rows.map(r => [r.code, ...reports.map(m => r.managers[m.market]), r.name, ...figures(r),
    ...reports.map(m => r.ranks[m.market]), r.articles.join(", ")]), 1);
  const gaps=reports.flatMap(r=>r.deliveryGaps??[]);
  if(gaps.length)table(book.addWorksheet("ЯМ · сверка доставок"),[
    ["Дата заказа","regular",undefined,18],["Номер заказа","regular",undefined,22],["Артикул","regular",undefined,28],
    ["Причина","regular",undefined,40],["Статус в отчёте Яндекса","regular",undefined,40],
  ],gaps.map(g=>[g.day,g.orderId,g.article,g.reason,g.status]),2);
  if(reports.some(r=>r.market==='ozon'&&r.items.some(x=>x.ozonBasis))){
    book.calcProperties.fullCalcOnLoad=true;
    const set=(cell:ExcelJS.Cell,formula:string)=>{
      if(typeof cell.value==='number'&&Number.isFinite(cell.value))cell.value={formula,result:cell.value};
    };
    const combined=new Map<string,string[]>();
    reports.forEach((report,j)=>{
      const name=labels[report.market],sheet=book.getWorksheet(name)!;
      const col=summary.getColumn(j+2).letter;
      const ref="'"+name+"'!";
      const last=report.items.length+1;
      report.items.forEach((item,index)=>{
        const i=index+2,id=identity(item);
        const refs=combined.get(id)??[];
        refs.push(ref+'#'+i);combined.set(id,refs);
        if(!item.ozonBasis)return;
        const f=profitFormulas(item.ozonBasis,i,true);
        const detailCells=sheet.getRow(1).values as unknown[];
        const fees=detailCells.flatMap((key,n)=>typeof key==="string"&&key.startsWith("Начисление · ")&&
          !key.startsWith("Начисление · Упаковка на складе FBS")&&!key.startsWith("Начисление · Оплата за клик (распределено")&&!key.startsWith("Начисление · Реклама по отчёту Ozon за период")
          &&typeof sheet.getCell(i,n).value==="number"?[sheet.getColumn(n).letter+i]:[]);
        const detailTotal=fees.reduce((sum,address)=>sum+Math.round(Number(sheet.getCell(address).value)*100),0);
        if(fees.length&&detailTotal===Math.round(Number(item.details["Начисления Ozon, ₽"])*100))
          f.W='ROUND(SUM('+fees.join(',')+'),2)';
        f.E="IF('Сводка'!"+col+"4>0,G"+i+"/'Сводка'!"+col+'4,"")';
        const click=extraIndex(sheet,"Начисление · Реклама по отчёту Ozon за период, ₽")??extraIndex(sheet,"Начисление · Оплата за клик (распределено из общих начислений Seller API), ₽");
        if(click&&typeof sheet.getCell(click+i).value==='number'){
          f.F='ROUND(W'+i+'-N'+i+'-P'+i+'-X'+i+'+'+click+i+',2)';
          const direct=Math.round((Number(item.details["Реклама Seller, ₽"])-Number(item.ozonBasis.allocated_seller_ppc??0))*100)/100;
          f.Y='ROUND('+click+i+'+('+direct+'),2)';
        }
        for(const [key,formula] of Object.entries(f))set(sheet.getCell(key+i),formula);
      });
      if(report.market!=='ozon'||!report.items.length)return;
      const range=(c:string)=>ref+c+'2:'+c+last;
      const line=(n:number,formula:string)=>set(summary.getCell(col+n),formula);
      for(const [n,c] of [[4,'G'],[7,'L'],[8,'K'],[13,'F'],[15,'H'],[16,'N'],[17,'P'],[22,'Z']] as const)
        line(n,'ROUND(SUM('+range(c)+'),2)');
      const adCol=extraIndex(sheet,"Начисление · Реклама по отчёту Ozon за период, ₽")??
        extraIndex(sheet,"Начисление · Оплата за клик (распределено из общих начислений Seller API), ₽");
      const pending=pendingOzonAdvertising(report.items);
      const correction=adCol?'SUMIF('+range('F')+',"",'+range(adCol)+')':String(pending);
      if(report.sharedExpenses?.length){
        const left=sheet.columnCount+2,right=left+1,letter=sheet.getColumn(right).letter;
        sheet.getColumn(left-1).width=3;
        sheet.getColumn(left).width=65;
        sheet.getColumn(right).width=22;
        const entries=report.sharedExpenses.map(x=>({...x}));
        const cents=entries.reduce((v,e)=>v+Math.round(e.amount*100),0);
        const diff=Math.round(report.adjustment*100)-cents;
        if(diff)entries.push({name:"Остаток без детализации",amount:diff/100});
        const panel=(n:number,name:string,amount:ExcelJS.CellValue,strong=false)=>{
          const a=sheet.getCell(n,left),b=sheet.getCell(n,right);
          a.value=name;b.value=amount;
          paint(a,strong?"summary":"regular",strong);paint(b,strong?"summary":"cost",strong,rub);
          a.alignment={wrapText:true,vertical:"middle"};
          if(name.length>56)sheet.getRow(n).height=Math.max(sheet.getRow(n).height||0,34);
        };
        const end=entries.length+1;
        const partial=report.items.some(x=>x.profit==null);
        const direct=Math.round(report.items.reduce((v,x)=>v+Math.round((x.profit??0)*100),0))/100;
        panel(1,"Нераспределённые расходы Ozon","Сумма, ₽",true);
        entries.forEach((e,k)=>panel(k+2,e.name,e.amount));
        panel(end+1,"Итог не по позициям",{formula:"ROUND(SUM("+letter+"2:"+letter+end+"),2)",result:report.adjustment},true);
        panel(end+2,partial?"Итог по рассчитанным позициям":"Итог по позициям",{formula:"ROUND(SUM(F2:F"+last+"),2)",result:direct},true);
        if(partial)panel(end+3,"Реклама по строкам без расчёта прибыли",{formula:correction.replaceAll(ref,""),result:pending});
        const tail=partial?end+4:end+3;
        panel(tail,partial?"Общий итог (предварительно)":"Общий итог",{formula:"ROUND(SUM("+letter+(end+1)+":"+letter+(tail-1)+"),2)",result:Math.round((direct+report.adjustment+pending)*100)/100},true);
        line(14,ref+letter+(end+1));
      }
      line(5,'ROUND('+col+'13+'+col+'14,2)');
      line(6,'IF('+col+'4>0,'+col+'5/'+col+'4,"")');
      line(10,'IF('+col+'4>0,'+col+'9/'+col+'4,"")');
      line(18,'COUNTBLANK('+range('A')+')');
      line(19,'COUNTBLANK('+range('F')+')');
      line(20,'ROUND(SUM('+range('F')+')+'+col+'14+('+correction+'),2)');
      for(const [n,c] of [[9,'H'],[11,'J']] as const){
        const cell=summary.getCell(col+n);
        const adjustment=Math.round((Number(cell.value)-report.items.reduce((s,r)=>s+Number(r[c==='H'?'advertising':'storage']),0))*100)/100;
        set(cell,'ROUND(SUM('+range(c)+')+('+adjustment+'),2)');
      }
    });
    const end=summary.getColumn(reports.length+1).letter,tot=summary.getColumn(reports.length+2).letter;
    for(const n of [4,5,6,7,8,9,10,11,13,14,15,16,17,18,19,20]){
      set(summary.getCell(tot+n),n===6||n===10?'IF('+tot+'4>0,'+tot+(n===6?5:9)+'/'+tot+'4,"")':'ROUND(SUM(B'+n+':'+end+n+'),2)');
    }
    const productSheet=book.getWorksheet("Товары")!;
    rows.forEach((r,i)=>{
      const refs=combined.get(r.id)!;
      ['F','G','H','I','J','K'].forEach((c,k)=>{
        const cell=productSheet.getCell(i+2,reports.length+3+k);
        const a=productSheet.getColumn(reports.length+5).letter+(i+2);
        const b=productSheet.getColumn(reports.length+4).letter+(i+2);
        set(cell,c==='I'?'IF('+b+'>0,'+a+'/'+b+',"")':'ROUND('+refs.map(ref=>ref.replace('#',c)).join('+')+',2)');
      });
    });
  }
  return book;
}

export async function saveReport(reports: MarketReport[], period: Period, catalog: Record<string, string>) {
  const buffer = await buildWorkbook(reports, period, catalog).xlsx.writeBuffer();
  const href = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = "ПАНДА — " + reports.map(r => labels[r.market]).join(" + ") + " — " + period.from + " — " + period.to + ".xlsx";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}
