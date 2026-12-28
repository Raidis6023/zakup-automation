export const groups = {
  tasks:"Задачи", mentions:"Упоминания", messenger:"Мессенджер", notes:"Напоминания",
  sync:"Выгрузки", purchase:"Закуп", ved:"ВЭД", finance:"Финансы", system:"Система"
};
export type Group=keyof typeof groups;
export const events = {
 assign:["tasks","Назначение и смена исполнителя"],department:["tasks","Новая задача отдела"],
 take:["tasks","Принятие в работу"],review:["tasks","Передача на проверку"],redo:["tasks","Возврат на доработку"],
 complete:["tasks","Завершение"],cancel:["tasks","Отмена"],deadline:["tasks","Перенос срока"],
 due:["tasks","Срок приближается"],late:["tasks","Просрочка"],comment:["tasks","Комментарии"],
 task:["tasks","Другие изменения задачи"],mention:["mentions","Персональное упоминание"],
 direct:["messenger","Личные сообщения"],group:["messenger","Сообщения в группах"],
 discussion:["messenger","Обсуждения и итоги"],membership:["messenger","Группы и права участников"],
 reminder:["notes","Заметки и напоминания"],success:["sync","Выгрузка завершена"],progress:["sync","Выполняется"],
 partial:["sync","Предварительные данные"],attention:["sync","Требуется внимание"],failure:["sync","Ошибка выгрузки"],
 stock:["purchase","Дефицит и остатки"],packing:["purchase","Упаковка и вес"],plan:["purchase","Расчёт и согласование"],weight:["purchase","Предел веса"],
 order:["ved","Заказы и смена статуса"],documents:["ved","Документы"],delivery:["ved","Производство, отгрузка и прибытие"],
 enot:["finance","Нет ЕНОТ"],cost:["finance","Нет себестоимости"],mayak:["finance","Нет ставки ТК «Маяк»"],
 profit:["finance","Прибыль не рассчитана"],duplicate:["finance","Возможное двойное списание"],recalculated:["finance","Пересчёт прибыли"],
 access:["system","Заявки и права доступа"],system:["system","Системные события"]
} as const;
export type Kind=keyof typeof events;
export type Channel="panel"|"toast"|"desktop"|"sound";
export type Prefs={channels:Record<Channel,boolean>;rules:Partial<Record<Kind,Partial<Record<Channel,boolean>>>>;
 preview:boolean;badges:boolean;volume:number;pause:string;scheduled:boolean;days:number[];start:string;end:string;zone:string;critical:boolean};
export const defaults:Prefs={channels:{panel:true,toast:true,desktop:false,sound:false},rules:{},preview:false,badges:true,volume:40,pause:"",scheduled:false,days:[1,2,3,4,5],start:"09:00",end:"18:00",zone:"Asia/Krasnoyarsk",critical:false};
export const locked=(k:Kind)=>["assign","review","redo","late","access","failure","duplicate"].includes(k);
export const chat=(k:Kind)=>k==="direct"||k==="group";
export function selected(p:Prefs,k:Kind,c:Channel){
 if(c==="panel"&&locked(k))return true;
 if(c==="panel"&&chat(k))return false;
 return p.rules[k]?.[c]??(c==="panel"||(!["success","progress","task","recalculated"].includes(k)&&(c==="toast"||k!=="group"&&k!=="comment")));
}
export function quiet(p:Prefs,urgent=false,now=new Date()){
 if(urgent&&p.critical)return false;
 if(p.pause==="always"||Date.parse(p.pause)>now.getTime())return true;
 if(!p.scheduled)return false;
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:p.zone,weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
 const part=(type:string)=>parts.find(x=>x.type===type)?.value;
 const day=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].indexOf(part("weekday")!);
 const t=part("hour")+":"+part("minute");
 if(p.start>p.end&&t<p.end)return !p.days.includes((day+6)%7);
 return !p.days.includes(day)||t<p.start||(p.start<p.end&&t>=p.end);
}
export function allowed(p:Prefs,k:Kind,c:Channel,urgent=false){
 return c==="panel"?selected(p,k,c):p.channels[c]&&selected(p,k,c)&&!quiet(p,urgent);
}
export type Notice={id:string;kind:Kind;title:string;body:string;href:string;at:string;unread:boolean;archive:boolean;wake:string|null;action:boolean;urgent:boolean;market:string;person:string;avatar?:string;state?:string;request?:string};
export type Inbox={user:string;items:Notice[];prefs:Prefs;kinds:Kind[];key:string;more:boolean;count:number;at:string};
