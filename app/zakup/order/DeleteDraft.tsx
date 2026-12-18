"use client";

import { useState, useTransition } from "react";
import TrashIcon from "@/app/ui/TrashIcon";
import { deleteDraft } from "./draftActions";

export default function DeleteDraft({ id, label }: { id: string; label: string }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  function remove() {
    if (pending || !window.confirm("Удалить черновик «" + label + "» из работы вместе со всеми позициями? Восстановить его в ПАНДЕ нельзя.")) return;
    setMessage("");
    start(async () => {
      try {
        setMessage(await deleteDraft(id));
      } catch {
        setMessage("Не удалось проверить результат. Обновите список черновиков.");
      }
    });
  }
  return <>
    {message && <span role="alert">{message}</span>}
    <button type="button" className="procurement-draft-delete" title="Удалить черновик"
      aria-label={"Удалить черновик «" + label + "»"} disabled={pending} onClick={remove}>
      <TrashIcon />
    </button>
  </>;
}
