"use client";

import {useState,useTransition} from "react";
import {transitions} from "@/lib/sandbox/catalog";
import {useConfirmAction} from "../../ui/ConfirmAction";
import Button from "../../ui/Button";
import {transition} from "./actions";

const prompts={
  verified:["Отметить проверенным","Подтвердите проверку в песочнице. Рабочая версия пока не изменится."],
  published:["Выпустить","Функция станет доступна в рабочей ПАНДЕ после обновления страницы. Тестовые данные не переносятся."],
  disabled:["Отключить","После обновления страницы функция исчезнет из рабочего режима. Сохранённые данные останутся."],
};
export default function ReleaseButton({id,title,stage,revision}:{
  id:string;title:string;stage:keyof typeof transitions;revision:number
}){
  const confirm=useConfirmAction();
  const [busy,start]=useTransition();
  const [error,setError]=useState<string|null>(null);
  const next=transitions[stage];
  const [action,text]=prompts[next];
  return <>
    <Button disabled={busy} variant={next==="published"?"primary":"secondary"} onClick={async()=>{
      if(!await confirm(action,"«"+title+"». "+text))return;
      start(async()=>{
        try{setError(await transition(id,revision,next))}
        catch{setError("Связь прервана. Обновите страницу, чтобы проверить статус.")}
      });
    }}>{busy?"Сохранение…":action}</Button>
    {error&&<span role="alert">{error}</span>}
  </>;
}
