import {createHash,randomUUID} from "node:crypto";
import {mkdirSync,readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import ozon from "@/data/commissions-ozon.json";
import ym from "@/data/commissions-ym.json";
import {applyEdits,type CategoryMarket,type CommissionBook,type RateEdit} from "./commission-format";

const bundled={ozon,ym};
const directory=join(process.cwd(),".next","cache","panda-commissions");
const filename=(market:CategoryMarket)=>join(directory,market+".json");
const books=new Map<CategoryMarket,{stamp:string;book:CommissionBook}>();
function makeBook(market:CategoryMarket,asOf:string,rows:string[][]):CommissionBook{
  const version=createHash("sha256").update(JSON.stringify([market,asOf,rows])).digest("hex").slice(0,20);
  return {market,asOf,version,rows};
}
export function currentBook(market:CategoryMarket):CommissionBook{
  const file=filename(market);
  const stat=statSync(file,{throwIfNoEntry:false,bigint:true});
  const stamp=stat ? String(stat.ino)+"-"+stat.mtimeNs : "bundled";
  const previous=books.get(market);
  if(previous?.stamp===stamp)return previous.book;
  const saved:CommissionBook|null=stat ? JSON.parse(readFileSync(file,"utf8")) : null;
  const {asOf,rows}=saved??bundled[market];
  const book=makeBook(market,asOf,rows);
  if(saved && (saved.market!==market || book.version!==saved.version || rows.length<bundled[market].rows.length))
    throw Error("Нарушена целостность справочника. Загрузка остановлена.");
  books.set(market,{stamp,book});
  return book;
}
export class StaleBook extends Error {}
export function updateBook(market:CategoryMarket,version:string,edits:RateEdit[]){
  // No await between the version check and atomic publication on the single web process.
  const current=currentBook(market);
  if(current.version!==version)throw new StaleBook("Справочник уже изменился. Обновите страницу и скачайте свежий файл.");
  if(!Array.isArray(edits)||!edits.length||edits.length>30000)throw Error("Проверьте количество изменений.");
  const book=makeBook(market,new Date().toISOString(),applyEdits(current,edits));
  mkdirSync(directory,{recursive:true,mode:0o700});
  const temp=filename(market)+"."+randomUUID()+".tmp";
  try {
    writeFileSync(temp,JSON.stringify(book),{flag:"wx",mode:0o600,flush:true});
    renameSync(temp,filename(market));
  } catch {
    try {unlinkSync(temp)}catch {}
    throw Error("Не удалось сохранить файл. Действующие ставки не изменены.");
  }
  books.delete(market);
  return book;
}
