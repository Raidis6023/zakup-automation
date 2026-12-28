"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import Button from "../ui/Button";
import { workflowStatusClass } from "./workflow-status-style";
type Status="ved_in_work"|"production_confirmed"|"in_transit";
const labels:Record<Status,string>={
 ved_in_work:"В работе ВЭД",
 production_confirmed:"Передан в производство",
 in_transit:"В пути",

};
export default function ExternalVedStatus({id,current,number}:{id:string;current:string;number:string}){
 const router=useRouter();
 const [value,setValue]=useState<Status>((Object.hasOwn(labels,current)?current:"ved_in_work") as Status);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function save(){
  setError("");
  if(value===current)return;
  setBusy(true);
  try{
   const r=await fetch("/api/ved-orders/external-status",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({id,status:value}),
   });
   const data=await r.json() as {ok?:boolean;error?:string};
   if(!r.ok||!data.ok)throw Error(data.error||"Не удалось обновить статус");
   router.refresh();
  }catch(e){setError(e instanceof Error?e.message:"Ошибка обновления");}
  finally{setBusy(false);}
 }
 return <div className="ved-status-edit">
  <span className={`ved-status ved-status-choice ${workflowStatusClass(value)}`}>
   <span className="ved-status-dot" aria-hidden="true"/>
   <select className="ved-status-select" value={value} aria-label={"Статус "+number} disabled={busy}
    onChange={e=>setValue(e.target.value as Status)}>
    {Object.entries(labels).slice(Math.max(0,Object.keys(labels).indexOf(current))).map(([key,label])=><option value={key} key={key}>{label}</option>)}
   </select>
  </span>
  {value!==current && <Button type="button" variant="secondary" disabled={busy} onClick={save}>
   {busy?"Сохраняем...":"Сохранить"}
  </Button>}
  {error&&<span role="alert" className="ved-status-edit-error">{error}</span>}
 </div>;
}
