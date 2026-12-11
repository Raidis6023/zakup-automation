/** Shared, side-effect-free routing and validation for browser file drops. */
export function acceptsDroppedFile(file: {name:string;type:string}, accept:string) {
  const tokens=accept.split(",").map(value=>value.trim().toLowerCase()).filter(Boolean);
  if(!tokens.length)return true;
  const name=file.name.toLowerCase(),mime=file.type.toLowerCase();
  return tokens.some(token=>token.startsWith(".")?name.endsWith(token):
    token.endsWith("/*")?mime.startsWith(token.slice(0,-1)):mime===token);
}
export function droppedFileError(files:ReadonlyArray<{name:string;type:string}>,accept:string,multiple:boolean) {
  if(!files.length)return "Перетащите файл, а не папку или ссылку.";
  if(!multiple&&files.length!==1)return "В это поле можно перетащить только один файл.";
  if(files.some(file=>!acceptsDroppedFile(file,accept)))return "Неподходящий формат файла. Допустимые форматы: "+accept+".";
  return "";
}
/** Never guess the destination when there are several active fields. */
export function resolveDropTarget<T>(all:readonly T[],direct:readonly T[]):T|null {
  if(direct.length===1)return direct[0];
  return direct.length===0&&all.length===1?all[0]:null;
}
