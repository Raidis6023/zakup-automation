import { DIRECT_UPLOAD, type Change, type Snapshot } from "@/lib/ved-documents/model";
export const endpoint = "/api/ved-documents";
export const fileUrl = (id: string) => endpoint + "?id=" + encodeURIComponent(id);
async function call(init?: RequestInit) {
  const response = await fetch(endpoint, { cache: "no-store", ...init });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error(response.status === 413 ? "Файл слишком большой." : "Проверьте подключение и вход в ПАНДУ.");
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Не удалось выполнить действие.");
  return data;
}
export function loadDrive(signal: AbortSignal): Promise<Snapshot> {
  return call({ signal });
}
export function change(data: Change) {
  return call({
    method: "POST",
    headers: { "x-panda-drive": "1", "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}
export async function upload(file: File, parent: string | null, progress?:(value:number)=>void) {
  if(file.size>DIRECT_UPLOAD){
    const send=(data:object)=>call({method:"POST",headers:{"x-panda-drive":"1","content-type":"application/json"},body:JSON.stringify(data)});
    const {Upload}=await import("tus-js-client");
    const {id,token}=await send({op:"beginUpload",name:file.name,size:file.size,parent});
    const endpoint=new URL("/storage/v1/upload/resumable/sign",process.env.NEXT_PUBLIC_SUPABASE_URL).href;
    await new Promise<void>((resolve,reject)=>{
      new Upload(file,{
        endpoint,chunkSize:DIRECT_UPLOAD,retryDelays:[0,1000,3000,5000],
        uploadDataDuringCreation:true,storeFingerprintForResuming:false,
        metadata:{bucketName:"ved-documents",objectName:id,contentType:"application/octet-stream",cacheControl:"0"},
        headers:{"x-signature":token,apikey:process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY??""},
        onProgress:(sent,total)=>progress?.(Math.floor(sent*100/total)),onSuccess:()=>resolve(),
        onError:()=>reject(Error("Не удалось загрузить файл частями. Проверьте соединение и лимит хранилища.")),
      }).start();
    });
    return send({op:"finishUpload",id});
  }
  return call({
    method: "POST",
    headers: {
      "x-panda-drive": "1",
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent(file.name),
      "x-file-size": String(file.size),
      "x-folder": parent || "",
    },
    body: file,
  });
}
