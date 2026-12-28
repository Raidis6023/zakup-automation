"use client";

import { useState, useTransition } from "react";
import Button from "@/app/ui/Button";
import { renameDraft } from "./draftActions";

export default function DraftTitle({id, number, title, editable}: {
  id: string; number: string; title: string | null; editable: boolean;
}) {
  const [editing,setEditing] = useState(false);
  const [pending,start] = useTransition();
  const [error,setError] = useState("");
  if (!editing) return <>
    {title && <div className="draft-name">{title}</div>}
    {editable && <button className="draft-name-action" type="button" aria-label={"Изменить название "+number}
      onClick={()=>{setEditing(true);setError("");}}>{title?"Переименовать":"Добавить название"}</button>}
  </>;
  return <form className="draft-name-form" onSubmit={event=>{
    event.preventDefault();
    const next = String(new FormData(event.currentTarget).get("title")??"");
    start(async()=>{
      try {
        const problem = await renameDraft(id,title,next);
        if (problem) setError(problem);
        else setEditing(false);
      } catch {setError("Не удалось сохранить название. Обновите список.");}
    });
  }}>
    <input className="input" type="text" name="title" defaultValue={title??""} maxLength={100} disabled={pending}
      aria-label={"Название "+number} placeholder="Например, садовый инструмент" />
    <Button type="submit" disabled={pending}>Сохранить</Button>
    <Button type="button" variant="secondary" disabled={pending} onClick={()=>setEditing(false)}>Отмена</Button>
    {error && <span role="alert">{error}</span>}
  </form>;
}
