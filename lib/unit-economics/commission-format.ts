export type CategoryMarket = "ozon" | "ym";
export type CommissionBook = {
  market: CategoryMarket;
  version: string;
  asOf: string;
  rows: string[][];
};
export const commissionColumns = {
  ozon: ["Тип товара", "Категория", "Группа", "FBO до 100 ₽", "FBO свыше 100 до 300 ₽", "FBO свыше 300 ₽",
    "FBS до 100 ₽", "FBS свыше 100 до 300 ₽", "FBS свыше 300 ₽", "Страхование < 300 ₽", "Страхование ≥ 300 ₽"],
  ym: ["Категория", "Полный путь", "FBY, %", "FBS, %"]
};
export const firstRate = (market: CategoryMarket) => market === "ozon" ? 3 : 2;
export const normalize = (s: string) => s.toLowerCase().replace(/ё/g,"е").replace(/\s+/g," ").trim();
export const identity = (market: CategoryMarket, row: string[]) =>
  row.slice(0,firstRate(market)).map(normalize).join(" | ");
export function rate(raw: string) {
  if (typeof raw!=="string" || !/^\d{1,3}([.,]\d{1,4})?\s*%$/.test(raw.trim())) throw Error("Укажите ставку со знаком %.");
  const value = Number(raw.trim().slice(0,-1).replace(",","."));
  if (value <= 0 || value > 100) throw Error("Нужна ставка больше 0% и не выше 100%.");
  return value / 100;
}
export type RateEdit = { index: number; values: string[] };
export function applyEdits(book: CommissionBook, edits: RateEdit[]){
  const {market} = book;
  const rows = book.rows.slice();
  const start = firstRate(market);
  const seen = new Set<number>();
  const touched = new Set<string>();
  const existing = new Set(rows.map(r=>identity(market,r)));
  for (const edit of edits) {
    if (!edit || !Number.isInteger(edit.index) || edit.index < 0 || edit.index > rows.length ||
      seen.has(edit.index) || !Array.isArray(edit.values) || edit.values.some(x=>typeof x!=="string"||!x.trim()||x.length>350))
      throw Error("Неверная или повторная строка.");
    const {index,values} = edit;
    seen.add(index);
    const adding = index === rows.length;
    const row = adding ? values : [...rows[index].slice(0,start),...values];
    const id = identity(market,row);
    if (row.length !== commissionColumns[market].length || id.length>420 ||
      (adding && market==="ym" && row[1].split(" / ").length>8) ||
      row.slice(0,start).some(s=>/^[=+@-]|[\t\n\r]| \| /.test(s.trim())) ||
      (adding && (existing.has(id) || (market==="ym" && normalize(row[1].split(" / ").pop()!)!==normalize(row[0])))))
      throw Error("Проверьте название, путь и столбцы в строке "+(index+2)+".");
    for (const value of row.slice(start)) rate(value);
    touched.add(id);
    existing.add(id);
    rows[index]=row;
  }
  const updated = new Map<string,string>();
  for (const row of rows) {
    const id=identity(market,row);
    if (!touched.has(id)) continue;
    const rates=row.slice(start).map(rate).join("|");
    if (updated.has(id) && updated.get(id)!==rates)
      throw Error("Разные ставки для одного пути. Сверьте все строки товара «"+row[0]+"».");
    updated.set(id,rates);
  }
  return rows;
}

// A stable row number keeps duplicate category paths distinct after sorting in Excel.
export const exportHeader = (book: CommissionBook) =>
  ["№ ПАНДА "+book.market+" "+book.version,...commissionColumns[book.market]];
export function compareSheet(book: CommissionBook, grid: string[][]) {
  const header=exportHeader(book);
  if (grid[0]?.length!==header.length || header.some((h,i)=>grid[0][i]!==h))
    throw Error("Скачайте актуальный Excel для этой площадки и сохраните заголовки.");
  const ids=new Set<number>();
  const edits:RateEdit[]=[];
  let next=book.rows.length;
  const start=firstRate(book.market);
  for(let line=1;line<grid.length;line++){
    const [number,...row]=grid[line].map(s=>s.trim());
    if(row.length!==header.length-1) throw Error("Проверьте столбцы в строке "+(line+1)+".");
    if(!number){edits.push({index:next++,values:row});continue}
    const index=Number(number)-1, old=book.rows[index];
    if(!old||ids.has(index)||old.slice(0,start).some((x,i)=>x!==row[i]))
      throw Error("Проверьте номер и категорию в строке "+(line+1)+".");
    ids.add(index);
    try {
      if(row.slice(start).some((x,i)=>rate(x)!==rate(old[start+i]))) edits.push({index,values:row.slice(start)});
    } catch {throw Error("Проверьте проценты в строке "+(line+1)+".")}
  }
  if(ids.size!==book.rows.length) throw Error("В файле отсутствуют строки справочника. Удаление при импорте запрещено.");
  applyEdits(book,edits);
  return edits;
}
