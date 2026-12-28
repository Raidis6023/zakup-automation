import {requireSandboxAdmin} from "@/lib/sandbox/access";
import PageHeader from "../../ui/PageHeader";
import s from "../../sandbox/sandbox.module.css";
export const dynamic="force-dynamic";
const labels:Record<string,string>={"ved-documents":"Документы ВЭД","workspace-messenger":"Мессенджер","panda-task-files":"Задачи"};
type Usage={stats:{id:string;max_size:number|null;objects:number;unknown_size:number;bytes:number;trash_size:number;recent:number}[];
  largest:{bucket_id:string;bytes:number;trashed:boolean}[]};
function size(n:number|null){
 if(n===null)return "Нет данных";
 const power=n?Math.min(3,Math.floor(Math.log(n)/Math.log(1024))):0;
 return (n/1024**power).toLocaleString("ru-RU",{maximumFractionDigits:2})+" "+["Б","КБ","МБ","ГБ"][power];
}
export default async function StoragePage(){
 const {db}=await requireSandboxAdmin();
 const {data,error}=await db.rpc("panda_storage_usage");
 const usage=data as Usage|null;
 const stats=usage?.stats??[];
 return <section className={s.content}>
   <PageHeader variant="admin" title="Файловое хранилище" description="Объём сохранённых файлов по разделам. Содержимое вложений и имена скрыты."/>
   {error||!usage||!stats.length?<p role="alert">Статистика хранилища недоступна.</p>:<>
     <h2>Занято по доступным данным · {size(stats.reduce((sum,row)=>sum+row.bytes,0))}</h2>
     {Object.entries(labels).map(([id,title])=>{
       const row=stats.find(r=>r.id===id);
       return <div key={id} className={s.line}><div><strong>{title}</strong>
         {row&&<p>Файлов {row.objects} · Добавлено за 7 дней {size(row.recent)}
           {id==="ved-documents"&&" · В корзине ВЭД "+size(row.trash_size)}
           {row.unknown_size>0&&" · Без данных о размере "+row.unknown_size}</p>}</div>
         {row?<><b>{size(row.bytes)}</b><span>Лимит файла {size(row.max_size)}</span></>:<span>Нет данных</span>}</div>
     })}
     <p>Лимиты заданы для разделов. Общий объём диска и свободное место сервер не передаёт.</p>
     <h2>Самые большие вложения</h2>
     <ol>{usage.largest.map((row,i)=><li className={s.line} key={i}>
       <span>{labels[row.bucket_id]} {row.trashed&&"· Корзина"}</span><strong>{size(row.bytes)}</strong>
     </li>)}</ol>
   </>}
 </section>;
}
